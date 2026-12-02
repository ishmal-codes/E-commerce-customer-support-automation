import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { handleChatTurn } from "@/server/chatController";
import { serverConfig } from "@/server/config";
import { checkRateLimit } from "@/server/rateLimiter";
import { getStorageAdapter } from "@/server/storage";
import type { TranscriptResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HistoryTurnSchema = z.object({
  role: z.enum(["user", "model"]),
  content: z.string().trim().min(1).max(2000),
});

const DemoStateSchema = z
  .object({
    refusalCount: z.number().int().min(0).max(10).optional(),
    awaitingHandoffConfirm: z.boolean().optional(),
    escalated: z.boolean().optional(),
    escalationRef: z.string().max(64).nullable().optional(),
  })
  .optional();

const ChatRequestSchema = z.object({
  message: z
    .string({ error: "message is required." })
    .trim()
    .min(1, "message is required.")
    .max(1500, "Message too long."),
  sessionId: z
    .string({ error: "sessionId is required." })
    .trim()
    .min(1, "sessionId is required.")
    .max(128, "sessionId too long.")
    .regex(/^[a-zA-Z0-9_-]+$/, "Invalid sessionId format."),
  history: z.array(HistoryTurnSchema).max(40).optional(),
  demoState: DemoStateSchema,
});

function corsHeaders(req: NextRequest): HeadersInit {
  const origin = req.headers.get("origin") || "";
  const allowed = serverConfig.allowedOrigins;
  if (!origin || allowed.length === 0) return {};
  if (allowed.includes("*") || allowed.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-desk-secret",
    };
  }
  return {};
}

export async function OPTIONS(req: NextRequest) {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return Response.json(
      {
        error: "Too many requests. Please wait before sending another message.",
        retryAfter: rl.retryAfterSec,
      },
      { status: 429, headers },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400, headers });
  }

  const parsed = ChatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message || "Invalid request.";
    return Response.json({ error: firstMsg }, { status: 400, headers });
  }

  const { message, sessionId, history, demoState } = parsed.data;
  const trimmedHistory = history?.slice(-serverConfig.session.maxTurns);

  try {
    const payload = await handleChatTurn({
      sessionId,
      message,
      history: trimmedHistory,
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

    return Response.json(payload, { headers });
  } catch (err) {
    console.error("[API /api/chat] Unexpected error:", err);
    return Response.json(
      { error: "Support assistant is temporarily unavailable. Please try again in a moment." },
      { status: 503, headers },
    );
  }
}

export async function GET(req: NextRequest) {
  const headers = corsHeaders(req);
  const sessionId = (req.nextUrl.searchParams.get("sessionId") ?? "").trim();
  if (!sessionId) {
    return Response.json({ error: "sessionId is required." }, { status: 400, headers });
  }

  const session = await getStorageAdapter().getSessionByToken(sessionId);
  const transcript: TranscriptResponse = session
    ? {
        sessionId,
        escalated: session.escalated && session.escalationStatus !== "resolved",
        escalationRef: session.escalationRef,
        messages: session.messages,
      }
    : {
        sessionId,
        escalated: false,
        escalationRef: null,
        messages: [],
      };

  return Response.json(transcript, { headers });
}
