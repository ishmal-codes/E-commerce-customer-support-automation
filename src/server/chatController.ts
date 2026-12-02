import { buildKnowledgeBaseFallback } from "./knowledgeBase";
import { detectLanguage, getLocalizedStrings } from "./language";
import { generateAgentResponse, type AgentTurnResult, type LlmDeps } from "./llm";
import { detectEscalation, sendEscalationNotification } from "./escalation";
import { validateGrounding } from "./groundingValidator";
import { stripMarkdown } from "./plainText";
import { buildSystemPrompt, REFUSAL_PHRASE } from "./promptBuilder";
import { getStorageAdapter, type StorageAdapter } from "./storage";
import type { ChatHistoryTurn, ChatResponse, DemoChatState } from "@/lib/types";

const YES_RE =
  /^(yes|yeah|yep|yup|sure|ok(ay)?|please|go ahead|do it|handoff|hand off|connect|human|agent|haan|han|ji|bilkul|zaroor|ہاں|جی)\b/i;

const DEFAULT_QUICK_REPLIES = [
  "Track my order",
  "Shipping times",
  "Returns & refunds",
  "Talk to a human",
];

export interface HandleChatInput {
  sessionId: string;
  message: string;
  history?: ChatHistoryTurn[];
  demoState?: DemoChatState;
  scheduleNotification: (task: () => Promise<void>) => void;
  storage?: StorageAdapter;
  llmDeps?: LlmDeps;
}

export async function handleChatTurn({
  sessionId,
  message,
  history: clientHistory,
  demoState,
  scheduleNotification,
  storage = getStorageAdapter(),
  llmDeps,
}: HandleChatInput): Promise<ChatResponse> {
  const session = await storage.getOrCreateSession(sessionId);

  // Merge prior history: prefer explicit client history if provided, else stored messages
  const storedHistory: ChatHistoryTurn[] = session.messages.slice(-20).map((m) => ({
    role: m.role === "user" ? "user" : "model",
    content: m.content,
  }));
  const history = clientHistory && clientHistory.length > 0 ? clientHistory : storedHistory;

  const recentUserMessages = history
    .filter((h) => h.role === "user")
    .slice(-2)
    .map((h) => h.content);
  const langMode = detectLanguage(message, recentUserMessages);
  const strings = getLocalizedStrings(langMode);

  // Persist user message to /tmp storage (best-effort)
  await storage.appendMessage(sessionId, "user", message);

  const isAlreadyEscalated =
    Boolean(demoState?.escalated) ||
    (session.escalated && session.escalationStatus === "open");

  if (isAlreadyEscalated) {
    const escalationRef = demoState?.escalationRef ?? session.escalationRef ?? `ESC-${1000 + session.sessionId}`;
    return {
      response: strings.alreadyEscalated,
      escalated: true,
      handoffJustHappened: false,
      escalationRef,
      quickReplies: DEFAULT_QUICK_REPLIES,
      orderCard: null,
      sourcesUsed: ["human_handoff"],
      costMetrics: null,
      demoState: {
        refusalCount: 0,
        awaitingHandoffConfirm: false,
        escalated: true,
        escalationRef,
      },
    };
  }

  const preCheck = detectEscalation(message);
  let refusalCount = demoState?.refusalCount ?? session.refusalCount ?? 0;
  let awaitingHandoffConfirm =
    demoState?.awaitingHandoffConfirm ?? session.awaitingHandoffConfirm ?? false;

  if (awaitingHandoffConfirm) {
    awaitingHandoffConfirm = false;
    if (YES_RE.test(message)) {
      const escalationRef = session.escalationRef || `ESC-${1000 + session.sessionId}`;
      const confirmText = strings.handoffAccepted;

      await storage.updateSession(sessionId, {
        escalated: true,
        escalationRef,
        escalationReason: "Customer confirmed they want a human specialist",
        escalationStatus: "open",
        refusalCount: 0,
        awaitingHandoffConfirm: false,
      });
      await storage.appendMessage(sessionId, "assistant", confirmText);

      scheduleNotification(() =>
        sendEscalationNotification({
          sessionId,
          userMessage: message,
          reason: "Customer confirmed they want a human specialist",
          llmResponse: confirmText,
        }),
      );

      return {
        response: confirmText,
        escalated: true,
        handoffJustHappened: true,
        escalationRef,
        quickReplies: DEFAULT_QUICK_REPLIES,
        orderCard: null,
        sourcesUsed: ["human_handoff"],
        costMetrics: null,
        demoState: {
          refusalCount: 0,
          awaitingHandoffConfirm: false,
          escalated: true,
          escalationRef,
        },
      };
    }
    refusalCount = 0;
  }

  const systemPrompt = buildSystemPrompt(langMode);
  let llmResult: AgentTurnResult;
  let refusalReason: string | null = null;
  let refusalHandled = false;
  let quickReplies: string[] | null = null;

  try {
    llmResult = await generateAgentResponse(
      { sessionId, systemPrompt, history, userMessage: message },
      llmDeps,
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[Chat] All LLM providers failed (${sessionId}): ${errMsg}`);
    const fallbackText = buildKnowledgeBaseFallback(message, langMode);
    await storage.appendMessage(sessionId, "assistant", fallbackText);
    return {
      response: fallbackText,
      escalated: preCheck.shouldEscalate,
      handoffJustHappened: false,
      escalationRef: session.escalationRef ?? null,
      quickReplies: ["Talk to a human", "Track my order", "Shipping times"],
      orderCard: null,
      sourcesUsed: ["kb_fallback"],
      costMetrics: null,
      demoState: {
        refusalCount: Math.min(refusalCount + 1, 2),
        awaitingHandoffConfirm: refusalCount + 1 >= 2,
        escalated: preCheck.shouldEscalate,
        escalationRef: session.escalationRef ?? null,
      },
    };
  }

  if (llmResult.providerUsed !== "none") {
    const grounding = validateGrounding(llmResult.text, {
      contextText: llmResult.toolContextText || "",
      products: llmResult.toolProducts || [],
    });
    if (!grounding.ok) {
      console.warn(
        `[Chat] Grounding violation blocked (${sessionId}): ${grounding.violations.join("; ")}`,
      );
      refusalReason = "refused: grounding violation";
      llmResult = { ...llmResult, text: REFUSAL_PHRASE };
    }
  }

  if (refusalReason && !preCheck.shouldEscalate) {
    refusalHandled = true;
    refusalCount += 1;
    if (refusalCount === 1) {
      llmResult = { ...llmResult, text: strings.firstRefusal };
      quickReplies = ["Talk to a human", "Track my order", "Shipping times"];
      refusalReason = null;
    } else {
      awaitingHandoffConfirm = true;
      refusalCount = 0;
      llmResult = { ...llmResult, text: strings.handoffConfirm };
      quickReplies = ["Yes, talk to a human", "No, I'll rephrase"];
      refusalReason = null;
    }
  }

  const passA = detectEscalation(
    message,
    llmResult.text,
    preCheck.shouldEscalate || refusalReason !== null,
    refusalReason || preCheck.reason,
  );

  let postCheck = passA;
  if (
    passA.shouldEscalate &&
    passA.reason.startsWith("low_confidence:") &&
    !preCheck.shouldEscalate &&
    !refusalReason
  ) {
    refusalHandled = true;
    refusalCount += 1;
    if (refusalCount === 1) {
      llmResult = { ...llmResult, text: strings.firstRefusal };
      quickReplies = ["Talk to a human", "Track my order", "Shipping times"];
    } else {
      awaitingHandoffConfirm = true;
      refusalCount = 0;
      llmResult = { ...llmResult, text: strings.handoffConfirm };
      quickReplies = ["Yes, talk to a human", "No, I'll rephrase"];
    }
    postCheck = { shouldEscalate: false, reason: "none" };
  }

  const isEscalated = postCheck.shouldEscalate;
  const cleanText = stripMarkdown(llmResult.text);

  let handoffJustHappened = false;
  let escalationRef = session.escalationRef ?? null;

  if (isEscalated) {
    if (!session.escalated) {
      handoffJustHappened = true;
      escalationRef = `ESC-${1000 + session.sessionId}`;
    }
    refusalCount = 0;
    await storage.updateSession(sessionId, {
      escalated: true,
      escalationRef,
      escalationReason: postCheck.reason,
      escalationStatus: "open",
      refusalCount: 0,
      awaitingHandoffConfirm: false,
    });

    scheduleNotification(() =>
      sendEscalationNotification({
        sessionId,
        userMessage: message,
        reason: postCheck.reason,
        llmResponse: cleanText,
      }),
    );
  } else {
    if (!refusalReason && !refusalHandled) {
      refusalCount = 0;
    }
    await storage.updateSession(sessionId, {
      refusalCount,
      awaitingHandoffConfirm,
    });
  }

  await storage.appendMessage(sessionId, "assistant", cleanText);

  const sourcesUsed = [
    ...new Set([
      ...llmResult.toolsCalled.map((t) => `tool:${t.tool}`),
      ...(llmResult.providerUsed !== "none" ? [llmResult.providerUsed] : []),
    ]),
  ];

  return {
    response: cleanText,
    escalated: isEscalated,
    handoffJustHappened,
    escalationRef,
    quickReplies: quickReplies && quickReplies.length > 0 ? quickReplies : DEFAULT_QUICK_REPLIES,
    orderCard: null,
    sourcesUsed,
    costMetrics: llmResult.costMetrics,
    demoState: {
      refusalCount,
      awaitingHandoffConfirm,
      escalated: isEscalated,
      escalationRef,
    },
  };
}
