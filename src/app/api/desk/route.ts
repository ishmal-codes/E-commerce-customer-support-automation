import type { DeskResponse } from "@/lib/types";
import { guardDeskRequest } from "@/lib/desk-auth";
import { getStorageAdapter } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/desk — the agent console's live queue + transcripts. */
export async function GET(req: Request) {
  const denied = guardDeskRequest(req);
  if (denied) return denied;

  const sessions = await getStorageAdapter().listSessions(50);

  const response: DeskResponse = {
    sessions: sessions.map((s) => ({
      sessionId: s.sessionId,
      token: s.token,
      escalated: s.escalated,
      escalationRef: s.escalationRef,
      escalationReason: s.escalationReason,
      escalationStatus: s.escalationStatus,
      createdAt: s.createdAt,
      lastMessageAt: s.lastMessageAt,
      messages: s.messages,
    })),
    stats: {
      totalConversations: sessions.length,
      openEscalations: sessions.filter(
        (s) => s.escalated && s.escalationStatus === "open",
      ).length,
      resolved: sessions.filter(
        (s) => s.escalated && s.escalationStatus === "resolved",
      ).length,
    },
  };

  return Response.json(response);
}
