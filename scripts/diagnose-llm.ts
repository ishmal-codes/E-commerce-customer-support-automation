import "dotenv/config";
import { GoogleGenerativeAI, type FunctionDeclaration } from "@google/generative-ai";
import Groq from "groq-sdk";
import { TOOL_DEFINITIONS, toGroqTools } from "../src/server/tools";

type ErrorCategory =
  | "ok"
  | "missing_key"
  | "invalid_key"
  | "model_not_found"
  | "rate_limited"
  | "timeout"
  | "bad_request"
  | "network"
  | "unknown";

function cleanEnv(val?: string): string {
  return (val || "").trim().replace(/^['"]|['"]$/g, "");
}

function categorizeError(err: unknown): { category: ErrorCategory; status?: number; detail: string } {
  const e = err as { status?: number; code?: string; message?: string; response?: { status?: number } };
  const status = e?.status ?? e?.response?.status;
  const msg = (e?.message || String(err)).replace(/AIza[0-9A-Za-z_-]{20,}/g, "***").replace(/gsk_[0-9A-Za-z_-]{20,}/g, "***");
  const lower = msg.toLowerCase();

  if (status === 401 || status === 403 || lower.includes("api_key_invalid") || lower.includes("invalid api key")) {
    return { category: "invalid_key", status, detail: msg.slice(0, 180) };
  }
  if (status === 404 || lower.includes("model_not_found") || lower.includes("is not found")) {
    return { category: "model_not_found", status, detail: msg.slice(0, 180) };
  }
  if (status === 429 || lower.includes("rate limit") || lower.includes("quota")) {
    return { category: "rate_limited", status, detail: msg.slice(0, 180) };
  }
  if (lower.includes("timed out") || lower.includes("timeout") || e?.code === "ETIMEDOUT") {
    return { category: "timeout", status, detail: msg.slice(0, 180) };
  }
  if (status === 400 || lower.includes("bad request") || lower.includes("invalid_request_error")) {
    return { category: "bad_request", status, detail: msg.slice(0, 180) };
  }
  if (lower.includes("enotfound") || lower.includes("econnrefused") || lower.includes("fetch failed")) {
    return { category: "network", status, detail: msg.slice(0, 180) };
  }
  return { category: "unknown", status, detail: msg.slice(0, 180) };
}

async function diagnoseGroq(apiKey: string, configuredModel: string) {
  console.log("\n=== GROQ DIAGNOSIS ===");
  console.log(`Configured GROQ_MODEL: ${configuredModel || "(unset)"}`);
  if (!apiKey) {
    console.log("Key status: missing_key");
    return;
  }
  console.log(`Key status: present (length=${apiKey.length})`);

  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    console.log(`GET /openai/v1/models -> HTTP ${res.status}`);
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (json.data || []).map((m) => m.id);
      console.log(`Available models (${ids.length}): ${ids.join(", ")}`);
      console.log(`Configured model exists: ${ids.includes(configuredModel)}`);
    } else {
      console.log(`Models list error: category=${categorizeError({ status: res.status, message: res.statusText }).category}`);
    }
  } catch (err) {
    console.log("Models list failed:", categorizeError(err));
  }

  // Test completion with exact app payload shape
  const modelsToTest = [...new Set([configuredModel, "openai/gpt-oss-120b", "llama-3.3-70b-versatile"].filter(Boolean))];
  const client = new Groq({ apiKey });
  for (const model of modelsToTest) {
    try {
      const isGptOss = model.includes("gpt-oss");
      const completion = await client.chat.completions.create({
        model,
        messages: [
          { role: "system", content: "Reply briefly in plain text." },
          { role: "user", content: "hi" },
        ],
        tools: toGroqTools() as never,
        tool_choice: "auto",
        temperature: isGptOss ? 1 : 0.3,
        max_tokens: 64,
      });
      console.log(`Completion [${model}] -> OK: "${(completion.choices?.[0]?.message?.content || "").slice(0, 80)}"`);
    } catch (err) {
      const info = categorizeError(err);
      console.log(`Completion [${model}] -> FAIL: category=${info.category} status=${info.status ?? "n/a"} detail=${info.detail}`);
    }
  }
}

async function diagnoseGemini(apiKey: string, configuredModel: string) {
  console.log("\n=== GEMINI DIAGNOSIS ===");
  console.log(`Configured GEMINI_MODEL: ${configuredModel || "(unset)"}`);
  if (!apiKey) {
    console.log("Key status: missing_key");
    return;
  }
  console.log(`Key status: present (length=${apiKey.length})`);

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    console.log(`GET /v1beta/models -> HTTP ${res.status}`);
    if (res.ok) {
      const json = (await res.json()) as {
        models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
      };
      const genModels = (json.models || [])
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""));
      console.log(`Available generateContent models (${genModels.length}): ${genModels.slice(0, 20).join(", ")}`);
      console.log(`Configured model exists: ${genModels.includes(configuredModel)}`);
    } else {
      console.log(`Models list error: category=${categorizeError({ status: res.status, message: res.statusText }).category}`);
    }
  } catch (err) {
    console.log("Models list failed:", categorizeError(err));
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  for (const modelName of [...new Set([configuredModel, "gemini-2.5-flash"].filter(Boolean))]) {
    try {
      const model = genAI.getGenerativeModel({ model: modelName });
      const chat = model.startChat({
        history: [],
        systemInstruction: { role: "system", parts: [{ text: "Reply briefly in plain text." }] },
        tools: [{ functionDeclarations: TOOL_DEFINITIONS as unknown as FunctionDeclaration[] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 64 },
      });
      const result = await chat.sendMessage("hi");
      console.log(`Completion [${modelName}] -> OK: "${(result.response.text() || "").slice(0, 80)}"`);
    } catch (err) {
      const info = categorizeError(err);
      console.log(`Completion [${modelName}] -> FAIL: category=${info.category} status=${info.status ?? "n/a"} detail=${info.detail}`);
    }
  }
}

async function main() {
  const groqKey = cleanEnv(process.env.GROQ_API_KEY);
  const groqModel = cleanEnv(process.env.GROQ_MODEL) || "openai/gpt-oss-120b";
  const geminiKey = cleanEnv(process.env.GEMINI_API_KEY);
  const geminiModel = cleanEnv(process.env.GEMINI_MODEL) || "gemini-3.5-flash-lite";

  await diagnoseGroq(groqKey, groqModel);
  await diagnoseGemini(geminiKey, geminiModel);
}

main().catch((err) => {
  console.error("Diagnostic failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
