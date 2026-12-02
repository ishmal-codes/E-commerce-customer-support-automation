import crypto from "node:crypto";
import { serverConfig } from "@/server/config";

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Compare against itself to keep timing uniform before returning false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Fail-closed shared-secret gate for /api/desk* endpoints.
 * If DESK_SECRET is not configured, all requests are rejected with 401.
 */
export function guardDeskRequest(req: Request): Response | null {
  const expected = serverConfig.desk.secret;
  if (!expected) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const provided = req.headers.get("x-desk-secret") || "";
  if (!provided || !constantTimeEqual(provided, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
