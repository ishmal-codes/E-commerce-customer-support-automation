import type { ChatHistoryTurn, DemoChatState } from "@/lib/types";
import { initKnowledgeBase } from "@/services/knowledgeBase.service";
import { initOrderData } from "@/services/orderLookup.service";
import { generateAgentResponse, type AgentTurnResult } from "@/services/llm.service";
import { detectEscalation, sendEscalationNotification } from "@/services/escalation.service";
import { validateGrounding } from "@/utils/groundingValidator";
import { buildSystemPrompt, REFUSAL_PHRASE } from "@/utils/promptBuilder";
import { stripMarkdown } from "@/utils/plainText";

const FIRST_REFUSAL_TEXT =
  "I couldn't find an answer to that in our store data. Could you rephrase your question? " +
  'If you\'d rather speak with a person, just say "talk to a human".';

const HANDOFF_CONFIRM_TEXT =
  "I still can't answer that confidently from our store data. " +
  "Would you like me to connect you with a human specialist? (yes / no)";

const YES_RE =
  /^(yes|yeah|yep|yup|sure|ok(ay)?|please|go ahead|do it|handoff|hand off|connect|human|agent)\b/i;

const DEFAULT_QUICK_REPLIES = [
  "Track my order",
  "Shipping times",
  "Returns & refunds",
  "Talk to a human",
];

let initialized = false;

function ensureDataInitialized() {
  if (initialized) return;
  initKnowledgeBase();
  initOrderData();
  initialized = true;
}

export interface ChatTurnInput {
  sessionToken: string;
  userMessage: string;
  history: ChatHistoryTurn[];
  demoState?: DemoChatState;
  scheduleNotification: (task: () => Promise<void>) => void;
}

export interface ChatTurnOutput {
  response: string;
  escalated: boolean;
  handoffJustHappened: boolean;
  escalationRef: string | null;
  quickReplies: string[];
  demoState: DemoChatState;
}

/**
 * Executes one customer support chat turn statelessly (Vercel serverless-safe).
 * Conversation history and turn-level state are supplied by the frontend.
 */
export async function runChatTurn({
  sessionToken,
  userMessage,
  history,
  demoState,
  scheduleNotification,
}: ChatTurnInput): Promise<ChatTurnOutput> {
  ensureDataInitialized();

  const nextState: DemoChatState = {
    refusalCount: demoState?.refusalCount ?? 0,
    awaitingHandoffConfirm: Boolean(demoState?.awaitingHandoffConfirm),
    escalated: Boolean(demoState?.escalated),
    escalationRef: demoState?.escalationRef ?? null,
  };

  // 1. Already handed off — bot steps aside in demo UI
  if (nextState.escalated) {
    return {
      response:
        "Thanks — in a live store setup, this message goes straight to the care team. For this demo, click '+' above to start a fresh AI conversation anytime.",
      escalated: true,
      handoffJustHappened: false,
      escalationRef: nextState.escalationRef ?? null,
      quickReplies: DEFAULT_QUICK_REPLIES,
      demoState: nextState,
    };
  }

  // 2. Pre-LLM escalation keyword scan
  const preCheck = detectEscalation(userMessage);

  // 3. Handoff confirmation pending from two-strike refusal flow
  if (nextState.awaitingHandoffConfirm) {
    nextState.awaitingHandoffConfirm = false;
    if (YES_RE.test(userMessage)) {
      const escalationRef = nextState.escalationRef || `ESC-${Math.floor(1000 + Math.random() * 9000)}`;
      const confirmText =
        "Of course — I've connected you with a human specialist. " +
        "They can see this whole conversation and will reply right here.";

      nextState.refusalCount = 0;
      nextState.escalated = true;
      nextState.escalationRef = escalationRef;

      scheduleNotification(() =>
        sendEscalationNotification({
          sessionId: sessionToken,
          userMessage,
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
        demoState: nextState,
      };
    }
    nextState.refusalCount = 0;
  }

  // 4. Function-calling LLM agent turn (Gemini primary -> Groq fallback)
  let llmResult: AgentTurnResult;
  let refusalReason: string | null = null;
  let refusalHandled = false;
  let quickReplies: string[] | null = null;

  const systemPrompt = buildSystemPrompt();
  try {
    llmResult = await generateAgentResponse({
      sessionId: sessionToken,
      systemPrompt,
      history,
      userMessage,
    });
  } catch (llmErr) {
    const errMsg = llmErr instanceof Error ? llmErr.message : String(llmErr);
    console.error(`[Chat] Agent turn failed (session: ${sessionToken}): ${errMsg}`);
    refusalReason = "refused: LLM agent unavailable";
    llmResult = {
      text: REFUSAL_PHRASE,
      providerUsed: "none",
      costMetrics: null,
      toolsCalled: [],
      toolContextText: "",
      toolProducts: [],
    };
  }

  // 5. Post-LLM grounding check
  if (llmResult.providerUsed !== "none") {
    const groundingCheck = validateGrounding(llmResult.text, {
      contextText: llmResult.toolContextText || "",
      products: llmResult.toolProducts || [],
    });
    if (!groundingCheck.ok) {
      console.warn(
        `[Chat] Grounding violation blocked (session: ${sessionToken}): ${groundingCheck.violations.join("; ")}`,
      );
      refusalReason = "refused: grounding violation — LLM response contained unsupported facts";
      llmResult = { ...llmResult, text: REFUSAL_PHRASE };
    }
  }

  // 6. Two-strike refusal flow (for deterministic refusals)
  if (refusalReason && !preCheck.shouldEscalate) {
    refusalHandled = true;
    nextState.refusalCount = (nextState.refusalCount || 0) + 1;
    if (nextState.refusalCount === 1) {
      llmResult = { ...llmResult, text: FIRST_REFUSAL_TEXT };
      quickReplies = ["Talk to a human", "Track my order", "Shipping times"];
      refusalReason = null;
    } else {
      nextState.awaitingHandoffConfirm = true;
      nextState.refusalCount = 0;
      llmResult = { ...llmResult, text: HANDOFF_CONFIRM_TEXT };
      quickReplies = ["Yes, talk to a human", "No, I'll rephrase"];
      refusalReason = null;
    }
  }

  // 7. Post-LLM escalation check
  const passA = detectEscalation(
    userMessage,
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
    nextState.refusalCount = (nextState.refusalCount || 0) + 1;
    if (nextState.refusalCount === 1) {
      llmResult = { ...llmResult, text: FIRST_REFUSAL_TEXT };
      quickReplies = ["Talk to a human", "Track my order", "Shipping times"];
    } else {
      nextState.awaitingHandoffConfirm = true;
      nextState.refusalCount = 0;
      llmResult = { ...llmResult, text: HANDOFF_CONFIRM_TEXT };
      quickReplies = ["Yes, talk to a human", "No, I'll rephrase"];
    }
    postCheck = { shouldEscalate: false, reason: "none" };
  }

  const isEscalated = postCheck.shouldEscalate;
  const escalationReason = postCheck.reason;

  // 8. Plain-text sanitization
  const cleanText = stripMarkdown(llmResult.text);

  // 9. Update stateless handoff state
  let handoffJustHappened = false;
  let escalationRef = nextState.escalationRef ?? null;

  if (isEscalated) {
    if (!nextState.escalated) {
      handoffJustHappened = true;
      escalationRef = `ESC-${Math.floor(1000 + Math.random() * 9000)}`;
    }
    nextState.refusalCount = 0;
    nextState.escalated = true;
    nextState.escalationRef = escalationRef;

    scheduleNotification(() =>
      sendEscalationNotification({
        sessionId: sessionToken,
        userMessage,
        reason: escalationReason,
        llmResponse: cleanText,
      }),
    );
  } else if (!refusalReason && !refusalHandled) {
    nextState.refusalCount = 0;
  }

  return {
    response: cleanText,
    escalated: isEscalated,
    handoffJustHappened,
    escalationRef,
    quickReplies: quickReplies && quickReplies.length > 0 ? quickReplies : DEFAULT_QUICK_REPLIES,
    demoState: nextState,
  };
}
