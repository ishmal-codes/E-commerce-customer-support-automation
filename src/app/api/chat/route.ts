import { after, type NextRequest } from "next/server";
import { runChatTurn } from "@/lib/chat-engine";
import type { ChatHistoryTurn, ChatResponse, DemoChatState, TranscriptResponse } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_HISTORY_TURNS = parseInt(process.env.SESSION_MAX_TURNS || "20", 10) || 20;

function sanitizeHistory(raw: unknown): ChatHistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const valid: ChatHistoryTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role === "user" || role === "model") && typeof content === "string" && content.trim()) {
      valid.push({ role, content: content.slice(0, 2000) });
    }
  }
  return valid.slice(-MAX_HISTORY_TURNS);
}

function sanitizeDemoState(raw: unknown): DemoChatState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    refusalCount: typeof obj.refusalCount === "number" ? obj.refusalCount : 0,
    awaitingHandoffConfirm: Boolean(obj.awaitingHandoffConfirm),
    escalated: Boolean(obj.escalated),
    escalationRef: typeof obj.escalationRef === "string" ? obj.escalationRef : null,
  };
}

/**
 * POST /api/chat — stateless Vercel-compatible endpoint:
 *   request:  { message: string, sessionId: string, history?: ChatHistoryTurn[], demoState?: DemoChatState }
 *   response: { response: string, escalated: boolean, ... }
 */
export async function POST(req: NextRequest) {
  let body: {
    message?: unknown;
    sessionId?: unknown;
    history?: unknown;
    demoState?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const message = typeof body.message === "string" ? body.message.trim() : "";
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";

  if (!message) {
    return Response.json({ error: "message is required." }, { status: 400 });
  }
  if (!sessionId) {
    return Response.json({ error: "sessionId is required." }, { status: 400 });
  }
  if (message.length > 1500) {
    return Response.json({ error: "Message too long." }, { status: 400 });
  }

  const history = sanitizeHistory(body.history);
  const demoState = sanitizeDemoState(body.demoState);

  try {
    const result = await runChatTurn({
      sessionToken: sessionId,
      userMessage: message,
      history,
      demoState,
      scheduleNotification: (task) => {
        after(async () => {
          try {
            await task();
          } catch (err) {
            console.error("[Escalation] Background notification failed:", err);
          }
        });
      },
    });

    const payload: ChatResponse = {
      response: result.response,
      escalated: result.escalated,
      handoffJustHappened: result.handoffJustHappened,
      escalationRef: result.escalationRef,
      quickReplies: result.quickReplies,
      orderCard: null,
      demoState: result.demoState,
    };

    return Response.json(payload);
  } catch (err) {
    console.error("[API /api/chat] Unexpected error:", err);
    return Response.json(
      { error: "Support assistant is temporarily unavailable. Please try again in a moment." },
      { status: 503 },
    );
  }
}

/** GET /api/chat?sessionId=… — stateless demo mode returns an empty transcript cleanly. */
export async function GET(req: NextRequest) {
  const sessionId = req.nextUrl.searchParams.get("sessionId") ?? "";
  if (!sessionId) {
    return Response.json({ error: "sessionId is required." }, { status: 400 });
  }
  const transcript: TranscriptResponse = {
    sessionId,
    escalated: false,
    escalationRef: null,
    messages: [],
  };
  return Response.json(transcript);
}
