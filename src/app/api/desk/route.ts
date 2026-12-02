import type { DeskResponse } from "@/lib/types";
import { guardDeskRequest } from "@/lib/desk-auth";

export const dynamic = "force-dynamic";

/** GET /api/desk — gracefully disabled in stateless demo mode (no database). */
export async function GET(req: Request) {
  const denied = guardDeskRequest(req);
  if (denied) return denied;

  const response: DeskResponse = {
    sessions: [],
    stats: { totalConversations: 0, openEscalations: 0, resolved: 0 },
    demoMode: true,
    notice:
      "Agent desk persistence is disabled in demo mode. Conversations are managed in the customer's browser session.",
  };

  return Response.json(response);
}
