import {
  GoogleGenerativeAI,
  type FunctionDeclaration,
  type GenerateContentResult,
} from "@google/generative-ai";
import Groq from "groq-sdk";
import { serverConfig } from "./config";
import {
  TOOL_DEFINITIONS,
  executeTool,
  extractProductsFromResult,
  summarizeToolResult,
  toGroqTools,
} from "./tools";

const MAX_TOOL_ROUNDS = 4;

export type LlmErrorCategory =
  | "missing_key"
  | "invalid_key"
  | "model_not_found"
  | "rate_limited"
  | "timeout"
  | "bad_request"
  | "network"
  | "unknown";

const lastProviderErrors: Record<"gemini" | "groq", LlmErrorCategory | null> = {
  gemini: null,
  groq: null,
};

export function getLlmStatus() {
  return {
    gemini: {
      configured: Boolean(serverConfig.gemini.apiKey),
      lastError: lastProviderErrors.gemini,
    },
    groq: {
      configured: Boolean(serverConfig.groq.apiKey),
      lastError: lastProviderErrors.groq,
    },
  };
}

export function categorizeLlmError(err: unknown): {
  category: LlmErrorCategory;
  status?: number;
} {
  const e = err as {
    status?: number;
    code?: string;
    message?: string;
    response?: { status?: number };
  };
  const status = e?.status ?? e?.response?.status;
  const lower = (e?.message || String(err)).toLowerCase();

  if (lower.includes("not configured") || lower.includes("missing_key")) {
    return { category: "missing_key", status };
  }
  if (
    status === 401 ||
    status === 403 ||
    lower.includes("api_key_invalid") ||
    lower.includes("invalid api key") ||
    lower.includes("unauthorized")
  ) {
    return { category: "invalid_key", status };
  }
  if (
    status === 404 ||
    lower.includes("model_not_found") ||
    lower.includes("is not found") ||
    lower.includes("does not exist")
  ) {
    return { category: "model_not_found", status };
  }
  if (status === 429 || lower.includes("rate limit") || lower.includes("quota")) {
    return { category: "rate_limited", status };
  }
  if (lower.includes("timed out") || lower.includes("timeout") || e?.code === "ETIMEDOUT") {
    return { category: "timeout", status };
  }
  if (status === 400 || lower.includes("bad request") || lower.includes("invalid_request_error")) {
    return { category: "bad_request", status };
  }
  if (
    lower.includes("enotfound") ||
    lower.includes("econnrefused") ||
    lower.includes("fetch failed")
  ) {
    return { category: "network", status };
  }
  return { category: "unknown", status };
}

const MODEL_PRICING: Record<string, { inputPerMToken: number; outputPerMToken: number }> = {
  "gemini-3.5-flash-lite": { inputPerMToken: 0.075, outputPerMToken: 0.3 },
  "gemini-3.8-flash": { inputPerMToken: 0.1, outputPerMToken: 0.4 },
  "gemini-2.5-flash": { inputPerMToken: 0.15, outputPerMToken: 0.6 },
  "openai/gpt-oss-120b": { inputPerMToken: 0.15, outputPerMToken: 0.6 },
  "openai/gpt-oss-20b": { inputPerMToken: 0.075, outputPerMToken: 0.3 },
  "qwen/qwen3.8-27b": { inputPerMToken: 0.2, outputPerMToken: 0.6 },
};

export function calculateCost(model: string, inputTokens: number, outputTokens: number): number {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return 0;
  const cost =
    (inputTokens / 1_000_000) * pricing.inputPerMToken +
    (outputTokens / 1_000_000) * pricing.outputPerMToken;
  return parseFloat(cost.toFixed(8));
}

export interface AgentTurnResult {
  text: string;
  providerUsed: "gemini" | "groq" | "none";
  costMetrics: {
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUSD: number;
    latencyMs: number;
  } | null;
  toolsCalled: Array<{ tool: string; args: Record<string, unknown>; summary: string }>;
  toolContextText: string;
  toolProducts: Array<{ title: string }>;
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs),
    ),
  ]);
}

interface Collector {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  toolsCalled: Array<{ tool: string; args: Record<string, unknown>; summary: string }>;
  toolResults: Array<{ tool: string; result: Record<string, unknown> }>;
}

function newCollector(): Collector {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    toolsCalled: [],
    toolResults: [],
  };
}

function recordToolExecution(
  collector: Collector,
  name: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
) {
  collector.toolsCalled.push({
    tool: name,
    args,
    summary: summarizeToolResult(name, result),
  });
  collector.toolResults.push({ tool: name, result });
}

function buildOutcome(
  collector: Collector,
  text: string,
  providerUsed: "gemini" | "groq",
  modelUsed: string,
  startTime: number,
): AgentTurnResult {
  return {
    text,
    providerUsed,
    costMetrics: {
      provider: providerUsed,
      model: modelUsed,
      inputTokens: collector.inputTokens,
      outputTokens: collector.outputTokens,
      totalTokens: collector.totalTokens,
      estimatedCostUSD: calculateCost(modelUsed, collector.inputTokens, collector.outputTokens),
      latencyMs: Date.now() - startTime,
    },
    toolsCalled: collector.toolsCalled,
    toolContextText: collector.toolResults
      .map((t) => `${t.tool}: ${JSON.stringify(t.result)}`)
      .join("\n"),
    toolProducts: collector.toolResults.flatMap((t) => extractProductsFromResult(t.result)),
  };
}

export interface RunnerOpts {
  modelName: string;
  systemPrompt: string;
  history: Array<{ role: string; content: string }>;
  userMessage: string;
  collector: Collector;
  timeoutMs: number;
}

export interface LlmDeps {
  geminiRunner?: (opts: RunnerOpts) => Promise<string>;
  groqRunner?: (opts: RunnerOpts) => Promise<string>;
  geminiModels?: string[];
  groqModels?: string[];
  timeoutMs?: number;
}

async function defaultGeminiRunner({
  modelName,
  systemPrompt,
  history,
  userMessage,
  collector,
  timeoutMs,
}: RunnerOpts): Promise<string> {
  if (!serverConfig.gemini.apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const genAI = new GoogleGenerativeAI(serverConfig.gemini.apiKey);
  const model = genAI.getGenerativeModel({ model: modelName });

  const geminiHistory = history.map((m) => ({
    role: m.role === "user" ? ("user" as const) : ("model" as const),
    parts: [{ text: m.content }],
  }));

  const chat = model.startChat({
    history: geminiHistory,
    systemInstruction: { role: "system", parts: [{ text: systemPrompt }] },
    tools: [{ functionDeclarations: TOOL_DEFINITIONS as unknown as FunctionDeclaration[] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
  });

  let pending:
    | string
    | {
        role: string;
        parts: Array<{ functionResponse: { name: string; response: { result: unknown } } }>;
      } = userMessage;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const result: GenerateContentResult = await withTimeout(
      chat.sendMessage(pending as string),
      `Gemini round ${round}`,
      timeoutMs,
    );
    const response = result.response;
    const usage = response.usageMetadata;
    collector.inputTokens += usage?.promptTokenCount || 0;
    collector.outputTokens += usage?.candidatesTokenCount || 0;
    collector.totalTokens += usage?.totalTokenCount || 0;

    const functionCalls = response.functionCalls ? response.functionCalls() : [];
    if (!functionCalls || functionCalls.length === 0) {
      return response.text() || "";
    }

    const responseParts = [];
    for (const fc of functionCalls) {
      const args = (fc.args || {}) as Record<string, unknown>;
      const toolResult = (await executeTool(fc.name, args)) as Record<string, unknown>;
      recordToolExecution(collector, fc.name, args, toolResult);
      responseParts.push({
        functionResponse: { name: fc.name, response: { result: toolResult } },
      });
    }
    pending = { role: "user", parts: responseParts };
  }

  return "";
}

async function defaultGroqRunner({
  modelName,
  systemPrompt,
  history,
  userMessage,
  collector,
  timeoutMs,
}: RunnerOpts): Promise<string> {
  if (!serverConfig.groq.apiKey) {
    throw new Error("GROQ_API_KEY is not configured");
  }

  const client = new Groq({ apiKey: serverConfig.groq.apiKey });
  const groqHistory = history.map((m) => ({
    role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant",
    content: m.content,
  }));

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: systemPrompt },
    ...groqHistory,
    { role: "user", content: userMessage },
  ];

  const isGptOss = modelName.includes("gpt-oss");

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const completion = await withTimeout(
      client.chat.completions.create({
        model: modelName,
        messages: messages as never,
        tools: toGroqTools() as never,
        tool_choice: "auto",
        temperature: isGptOss ? 1 : 0.3,
        max_tokens: 1024,
      }),
      `Groq round ${round}`,
      timeoutMs,
    );

    collector.inputTokens += completion.usage?.prompt_tokens || 0;
    collector.outputTokens += completion.usage?.completion_tokens || 0;
    collector.totalTokens += completion.usage?.total_tokens || 0;

    const msg = completion.choices?.[0]?.message;
    if (!msg) return "";

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      return msg.content || "";
    }

    messages.push({
      role: "assistant",
      content: msg.content || null,
      tool_calls: msg.tool_calls,
    });
    for (const tc of msg.tool_calls) {
      let args: Record<string, unknown> = {};
      try {
        args = tc.function?.arguments
          ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
          : {};
      } catch {
        args = {};
      }
      const toolResult = (await executeTool(tc.function.name, args)) as Record<string, unknown>;
      recordToolExecution(collector, tc.function.name, args, toolResult);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(toolResult),
      });
    }
  }

  return "";
}

async function tryProviderChain(
  provider: "gemini" | "groq",
  models: string[],
  runner: (opts: RunnerOpts) => Promise<string>,
  opts: {
    sessionId: string;
    systemPrompt: string;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
    providerBudgetMs: number;
    startTime: number;
  },
): Promise<AgentTurnResult | null> {
  let lastErr: unknown = null;
  const perAttemptTimeout = Math.max(
    4000,
    Math.floor(opts.providerBudgetMs / Math.max(1, Math.min(models.length, 2))),
  );

  for (const modelName of models) {
    const collector = newCollector();
    try {
      const text = await runner({
        modelName,
        systemPrompt: opts.systemPrompt,
        history: opts.history,
        userMessage: opts.userMessage,
        collector,
        timeoutMs: perAttemptTimeout,
      });
      lastProviderErrors[provider] = null;
      return buildOutcome(collector, text, provider, modelName, opts.startTime);
    } catch (err) {
      lastErr = err;
      const { category, status } = categorizeLlmError(err);
      lastProviderErrors[provider] = category;
      console.error(
        `[LLM] provider=${provider} model=${modelName} category=${category} status=${status ?? "n/a"} session=${opts.sessionId}`,
      );

      // Do not replay into another model/provider if tools already ran mid-turn
      if (collector.toolsCalled.length > 0) {
        throw err;
      }
      // If key is missing or invalid, trying more models on the same provider won't help
      if (category === "missing_key" || category === "invalid_key") {
        break;
      }
    }
  }

  if (lastErr) return null;
  return null;
}

export async function generateAgentResponse(
  {
    sessionId,
    systemPrompt,
    history,
    userMessage,
  }: {
    sessionId: string;
    systemPrompt: string;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
  },
  deps?: LlmDeps,
): Promise<AgentTurnResult> {
  const startTime = Date.now();
  const providerBudgetMs = deps?.timeoutMs ?? serverConfig.llm.timeoutMs;
  const runGemini = deps?.geminiRunner ?? defaultGeminiRunner;
  const runGroq = deps?.groqRunner ?? defaultGroqRunner;
  const geminiModels = deps?.geminiModels ?? serverConfig.gemini.models;
  const groqModels = deps?.groqModels ?? serverConfig.groq.models;

  const geminiOutcome = await tryProviderChain("gemini", geminiModels, runGemini, {
    sessionId,
    systemPrompt,
    history,
    userMessage,
    providerBudgetMs,
    startTime,
  });
  if (geminiOutcome) return geminiOutcome;

  const groqOutcome = await tryProviderChain("groq", groqModels, runGroq, {
    sessionId,
    systemPrompt,
    history,
    userMessage,
    providerBudgetMs,
    startTime,
  });
  if (groqOutcome) return groqOutcome;

  throw new Error("All configured LLM providers and fallback models failed.");
}
