import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectLanguage } from "../src/server/language";
import { detectEscalation } from "../src/server/escalation";
import {
  cleanEnv,
  computeProviderTimeoutMs,
  parseModelList,
} from "../src/server/config";
import { categorizeLlmError, generateAgentResponse } from "../src/server/llm";
import {
  getShopifyOrderById,
  mapFulfillmentStatus,
  normaliseShopifyOrder,
  verifyOrderAccess,
} from "../src/server/shopify";
import { TmpJsonStorageAdapter } from "../src/server/storage";
import { executeTool } from "../src/server/tools";

test("detectLanguage accurately classifies 32+ sentences across all 4 modes", () => {
  const cases: Array<[string, string[], "english" | "roman_urdu" | "urdu_script" | "mixed"]> = [
    // English (8)
    ["Where is my order #10240?", [], "english"],
    ["What is your return policy for iPhones?", [], "english"],
    ["How much does express shipping cost?", [], "english"],
    ["Do you have AirPods Pro in stock?", [], "english"],
    ["Can I cancel my order after placing it?", [], "english"],
    ["What is the most expensive product you sell?", [], "english"],
    ["My package arrived damaged, please help.", [], "english"],
    ["Thanks for checking that for me!", [], "english"],

    // Roman Urdu (9)
    ["Mera order #10240 kahan hai?", [], "roman_urdu"],
    ["Aapki return policy kya hai?", [], "roman_urdu"],
    ["iPhone 15 Pro ki qeemat kitni hai?", [], "roman_urdu"],
    ["Kya aapke paas AirPods available hain?", [], "roman_urdu"],
    ["Mujhe apna order track karna hai", [], "roman_urdu"],
    ["Bhai mera parcel abhi tak nahi aaya", [], "roman_urdu"],
    ["Shukriya, aap ne bohat madad ki", [], "roman_urdu"],
    ["Assalam o alaikum, delivery kitne din mein hoti hai?", [], "roman_urdu"],
    ["Yeh phone toot gaya hai, wapas kaise karoon?", [], "roman_urdu"],

    // Urdu Script (8)
    ["میرا آرڈر #10240 کہاں ہے؟", [], "urdu_script"],
    ["آپ کی واپسی کی پالیسی کیا ہے؟", [], "urdu_script"],
    ["شپنگ میں کتنے دن لگتے ہیں؟", [], "urdu_script"],
    ["مجھے اپنے آرڈر کا اسٹیٹس جاننا ہے", [], "urdu_script"],
    ["کیا یہ پروڈکٹ اسٹاک میں موجود ہے؟", [], "urdu_script"],
    ["براہ کرم میری مدد کریں", [], "urdu_script"],
    ["بہت شکریہ آپ کی رہنمائی کا", [], "urdu_script"],
    ["آئی فون کی قیمت بتا دیں", [], "urdu_script"],

    // Mixed (7)
    ["Mera order #10240 delay ho raha hai, please check shipping status", [], "mixed"],
    ["Kya international shipping available hai for express delivery?", [], "mixed"],
    ["What is the price aur warranty coverage of iPhone 15?", [], "mixed"],
    ["میرا order tracking status check کر دیں please", [], "mixed"],
    ["Can you check mera return request status for damaged product?", [], "mixed"],
    ["Please help, mera payment issue aa raha hai checkout par", [], "mixed"],
    ["Return policy kya hai if product is broken or damaged?", [], "mixed"],
  ];

  assert.ok(cases.length >= 30);
  for (const [msg, hist, expected] of cases) {
    assert.equal(detectLanguage(msg, hist), expected, `Failed for: "${msg}"`);
  }

  // Neutral follow-up inherits prior user language
  assert.equal(detectLanguage("#10240", ["Mera order kahan hai?"]), "roman_urdu");
  assert.equal(detectLanguage("yes", ["میرا آرڈر کہاں ہے؟"]), "urdu_script");
});

test("verifyOrderAccess and get_order_status enforce email/phone verification", async () => {
  const sample = {
    customerEmail: "sarah.khan@example.com",
    customerPhone: "+92-300-1234567",
  };
  assert.equal(verifyOrderAccess(sample, { email: "SARAH.KHAN@example.com" }), true);
  assert.equal(verifyOrderAccess(sample, { phone: "03001234567" }), true);
  assert.equal(verifyOrderAccess(sample, { email: "wrong@example.com" }), false);
  assert.equal(verifyOrderAccess(sample, {}), false);

  const unverified = (await executeTool("get_order_status", { order_id: "10240" })) as Record<
    string,
    unknown
  >;
  assert.equal(unverified.found, true);
  assert.equal(unverified.verification_required, true);
  assert.equal(unverified.order, undefined);
});

test("detectEscalation handles English, Roman Urdu, Urdu script, and low-confidence", () => {
  assert.equal(detectEscalation("I want a refund right now").shouldEscalate, true);
  assert.equal(detectEscalation("Mujhe insan se baat karni hai").shouldEscalate, true);
  assert.equal(detectEscalation("مجھے ایجنٹ سے بات کرنی ہے").shouldEscalate, true);
  assert.equal(detectEscalation("Where is my package?", "I'm not sure about that").shouldEscalate, true);
  assert.equal(detectEscalation("What colors does iPhone 15 come in?", "Blue and Black").shouldEscalate, false);
});

test("TmpJsonStorageAdapter supports atomic concurrent writes, caps, and lazy TTL", async () => {
  const tmpFile = path.join(os.tmpdir(), `trevolk-test-${Date.now()}-${Math.random()}.json`);
  try {
    const adapter = new TmpJsonStorageAdapter({
      filePath: tmpFile,
      ttlMs: 60_000,
      maxMessages: 5,
      maxSessions: 10,
    });

    await Promise.all([
      adapter.appendMessage("s_concurrent", "user", "msg 1"),
      adapter.appendMessage("s_concurrent", "assistant", "msg 2"),
      adapter.appendMessage("s_concurrent", "user", "msg 3"),
      adapter.appendMessage("s_concurrent", "assistant", "msg 4"),
      adapter.appendMessage("s_concurrent", "user", "msg 5"),
      adapter.appendMessage("s_concurrent", "assistant", "msg 6"),
    ]);

    const session = await adapter.getSessionByToken("s_concurrent");
    assert.ok(session);
    assert.equal(session.messages.length, 5); // capped to last 5

    // Corrupt file recovers cleanly without crashing
    fs.writeFileSync(tmpFile, "{bad json", "utf8");
    const recovered = await adapter.getSessionByToken("s_concurrent");
    assert.equal(recovered, null);

    // Lazy TTL expiration
    const expiredAdapter = new TmpJsonStorageAdapter({ filePath: tmpFile, ttlMs: -1 });
    await expiredAdapter.appendMessage("s_ttl", "user", "hello");
    const expired = await expiredAdapter.getSessionByToken("s_ttl");
    assert.equal(expired, null);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test("Shopify mapper and retry handle 429/5xx backoff", async () => {
  assert.equal(mapFulfillmentStatus("fulfilled", "paid"), "Shipped / Fulfilled");
  assert.equal(mapFulfillmentStatus(null, "refunded"), "Refunded");

  const mapped = normaliseShopifyOrder({
    name: "#10999",
    email: "Ali@Example.com",
    fulfillment_status: "fulfilled",
    financial_status: "paid",
    line_items: [{ title: "iPhone 15", variant_title: "128GB", quantity: 1 }],
    fulfillments: [{ tracking_numbers: ["TRK123"], tracking_urls: ["https://track.test/TRK123"] }],
    customer: { first_name: "Ali", last_name: "Raza" },
  });
  assert.equal(mapped.orderId, "#10999");
  assert.equal(mapped.customerEmail, "ali@example.com");
  assert.equal(mapped.trackingNumber, "TRK123");
  assert.equal(mapped.isLive, true);

  let attempts = 0;
  const mockClient = {
    get: async () => {
      attempts++;
      if (attempts < 2) {
        const err = new Error("Rate limited") as Error & { response?: { status: number } };
        err.response = { status: 429 };
        throw err;
      }
      return {
        data: {
          orders: [
            {
              name: "#10999",
              email: "ali@example.com",
              fulfillment_status: "fulfilled",
              financial_status: "paid",
              line_items: [{ title: "iPhone 15", quantity: 1 }],
            },
          ],
        },
      };
    },
  };

  const order = await getShopifyOrderById("10999", mockClient as never);
  assert.equal(attempts, 2);
  assert.equal(order?.orderId, "#10999");
});

test("LLM failover routes to Groq when Gemini fails", async () => {
  const res = await generateAgentResponse(
    {
      sessionId: "test-failover",
      systemPrompt: "Test prompt",
      history: [],
      userMessage: "Hi",
    },
    {
      geminiRunner: async () => {
        throw new Error("Gemini timed out");
      },
      groqRunner: async ({ collector }) => {
        collector.inputTokens = 100;
        collector.outputTokens = 20;
        collector.totalTokens = 120;
        return "Hello from Groq fallback!";
      },
    },
  );

  assert.equal(res.providerUsed, "groq");
  assert.equal(res.text, "Hello from Groq fallback!");
  assert.equal(res.costMetrics?.totalTokens, 120);
});

test("LLM model fallback list, error categorization, and Hobby timeout budgeting", async () => {
  assert.equal(cleanEnv('  "openai/gpt-oss-120b"  '), "openai/gpt-oss-120b");
  assert.equal(cleanEnv("  'my-key' "), "my-key");
  assert.deepEqual(
    parseModelList("llama-3.1-8b-instant", "openai/gpt-oss-120b, openai/gpt-oss-20b", ["openai/gpt-oss-120b"]),
    ["llama-3.1-8b-instant", "openai/gpt-oss-120b", "openai/gpt-oss-20b"],
  );
  // Timeout budgeting caps per-provider timeout at 18,000 ms for Hobby 60s route
  assert.equal(computeProviderTimeoutMs("15000"), 15000);
  assert.equal(computeProviderTimeoutMs("45000"), 18000);

  assert.equal(categorizeLlmError({ status: 404, message: "model_not_found" }).category, "model_not_found");
  assert.equal(categorizeLlmError({ status: 401, message: "Unauthorized" }).category, "invalid_key");
  assert.equal(categorizeLlmError({ status: 429, message: "Rate limit" }).category, "rate_limited");
  assert.equal(categorizeLlmError(new Error("Groq round 0 timed out")).category, "timeout");

  const tried: string[] = [];
  const res = await generateAgentResponse(
    { sessionId: "test-model-list", systemPrompt: "Test", history: [], userMessage: "Hi" },
    {
      geminiModels: ["gemini-bad"],
      groqModels: ["retired-groq-model", "openai/gpt-oss-120b"],
      geminiRunner: async () => {
        throw Object.assign(new Error("GEMINI_API_KEY is not configured"), {});
      },
      groqRunner: async ({ modelName }) => {
        tried.push(modelName);
        if (modelName === "retired-groq-model") {
          throw Object.assign(new Error("model_not_found"), { status: 404 });
        }
        return "Recovered via second Groq model!";
      },
    },
  );

  assert.deepEqual(tried, ["retired-groq-model", "openai/gpt-oss-120b"]);
  assert.equal(res.providerUsed, "groq");
  assert.equal(res.costMetrics?.model, "openai/gpt-oss-120b");
  assert.equal(res.text, "Recovered via second Groq model!");
});
