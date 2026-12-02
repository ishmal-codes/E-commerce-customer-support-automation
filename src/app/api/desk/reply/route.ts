import { z } from "zod";
import { guardDeskRequest } from "@/lib/desk-auth";
import { getStorageAdapter } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ReplySchema = z.object({
  sessionId: z.number().int().positive("sessionId is required."),
  message: z.string().trim().min(1, "message is required.").max(1500, "message is required."),
});

/** POST /api/desk/reply — an agent's reply appears in the customer's transcript. */
export async function POST(req: Request) {
  const denied = guardDeskRequest(req);
  if (denied) return denied;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = ReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message || "Invalid request.";
    return Response.json({ error: firstMsg }, { status: 400 });
  }

  const storage = getStorageAdapter();
  const session = await storage.getSessionById(parsed.data.sessionId);
  if (!session) {
    return Response.json({ error: "Session not found." }, { status: 404 });
  }

  await storage.appendMessage(session.token, "agent", parsed.data.message);
  return Response.json({ ok: true });
}
