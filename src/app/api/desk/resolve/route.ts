import { guardDeskRequest } from "@/lib/desk-auth";

export const dynamic = "force-dynamic";

/** POST /api/desk/resolve — disabled in stateless demo mode (no database). */
export async function POST(req: Request) {
  const denied = guardDeskRequest(req);
  if (denied) return denied;

  return Response.json(
    {
      ok: false,
      demoMode: true,
      error: "Escalation resolution is disabled in stateless demo mode (no database configured).",
    },
    { status: 503 },
  );
}
