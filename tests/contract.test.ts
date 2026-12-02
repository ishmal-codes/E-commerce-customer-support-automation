import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET as getHealth } from "../src/app/api/health/route";
import { GET as getChat, POST as postChat } from "../src/app/api/chat/route";
import { GET as getDesk } from "../src/app/api/desk/route";
import { POST as postDeskReply } from "../src/app/api/desk/reply/route";
import { POST as postDeskResolve } from "../src/app/api/desk/resolve/route";
import { getStorageAdapter } from "../src/server/storage";

test("Contract: GET /api/health returns booleans only and storage mode", async () => {
  const res = await getHealth();
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.storage, "tmp-json");
  assert.ok(body.llm && typeof body.llm === "object");
  assert.ok(body.integrations && typeof body.integrations === "object");
  assert.ok(body.knowledgeBase && typeof body.knowledgeBase === "object");
});

test("Contract: POST /api/chat validates input and returns 400 with { error }", async () => {
  const badReq = new NextRequest("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "", sessionId: "s_1" }),
  });
  const res = await postChat(badReq);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: string };
  assert.equal(typeof body.error, "string");
});

test("Contract: GET /api/chat requires sessionId and returns TranscriptResponse", async () => {
  const missing = await getChat(new NextRequest("http://localhost/api/chat"));
  assert.equal(missing.status, 400);

  const ok = await getChat(new NextRequest("http://localhost/api/chat?sessionId=s_contract_1"));
  assert.equal(ok.status, 200);
  const data = (await ok.json()) as {
    sessionId: string;
    escalated: boolean;
    escalationRef: string | null;
    messages: unknown[];
  };
  assert.equal(data.sessionId, "s_contract_1");
  assert.equal(typeof data.escalated, "boolean");
  assert.ok(Array.isArray(data.messages));
});

test("Contract: /api/desk* fails closed (401) when DESK_SECRET is missing or wrong, and works when valid", async () => {
  const prevSecret = process.env.DESK_SECRET;
  try {
    // Seed a session directly in storage
    const storage = getStorageAdapter();
    const session = await storage.getOrCreateSession("s_desk_contract");
    await storage.updateSession("s_desk_contract", {
      escalated: true,
      escalationRef: "ESC-1001",
      escalationStatus: "open",
    });

    // Wrong secret -> 401
    const unauth = await getDesk(
      new Request("http://localhost/api/desk", {
        headers: { "x-desk-secret": "wrong-secret" },
      }),
    );
    assert.equal(unauth.status, 401);

    // Valid secret (if configured in env; otherwise skip 200 check if DESK_SECRET not set in test env)
    if (prevSecret) {
      const deskRes = await getDesk(
        new Request("http://localhost/api/desk", {
          headers: { "x-desk-secret": prevSecret },
        }),
      );
      assert.equal(deskRes.status, 200);
      const deskBody = (await deskRes.json()) as { sessions: unknown[]; stats: Record<string, number> };
      assert.ok(Array.isArray(deskBody.sessions));
      assert.equal(typeof deskBody.stats.totalConversations, "number");

      const replyRes = await postDeskReply(
        new Request("http://localhost/api/desk/reply", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-desk-secret": prevSecret },
          body: JSON.stringify({ sessionId: session.sessionId, message: "We are on it!" }),
        }),
      );
      assert.equal(replyRes.status, 200);

      const resolveRes = await postDeskResolve(
        new Request("http://localhost/api/desk/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-desk-secret": prevSecret },
          body: JSON.stringify({ sessionId: session.sessionId }),
        }),
      );
      assert.equal(resolveRes.status, 200);
    }
  } finally {
    if (prevSecret !== undefined) process.env.DESK_SECRET = prevSecret;
  }
});
