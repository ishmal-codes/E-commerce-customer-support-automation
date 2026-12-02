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

const MODEL_PRICING: Record<string, { inputPerMToken: number; outputPerMToken: number }> = {
  "gemini-3.5-flash-lite": { inputPerMToken: 0.075, outputPerMToken: 0.3 },
  "gemini-3.8-flash": { inputPerMToken: 0.1, outputPerMToken: 0.4 },
  "gemini-1.5-flash": { inputPerMToken: 0.075, outputPerMToken: 0.3 },
  "openai/gpt-oss-120b": { inputPerMToken: 0.15, outputPerMToken: 0.6 },
  "openai/gpt-oss-20b": { inputPerMToken: 0.075, outputPerMToken: 0.3 },
  "llama-3.1-8b-instant": { inputPerMToken: 0.05, outputPerMToken: 0.08 },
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
  startTime: number,
): AgentTurnResult {
  const model =
    providerUsed === "gemini" ? serverConfig.gemini.model : serverConfig.groq.model;
  return {
    text,
    providerUsed,
    costMetrics: {
      provider: providerUsed,
      model,
      inputTokens: collector.inputTokens,
      outputTokens: collector.outputTokens,
      totalTokens: collector.totalTokens,
      estimatedCostUSD: calculateCost(model, collector.inputTokens, collector.outputTokens),
      latencyMs: Date.now() - startTime,
    },
    toolsCalled: collector.toolsCalled,
    toolContextText: collector.toolResults
      .map((t) => `${t.tool}: ${JSON.stringify(t.result)}`)
      .join("\n"),
    toolProducts: collector.toolResults.flatMap((t) => extractProductsFromResult(t.result)),
  };
}

export interface LlmDeps {
  geminiRunner?: (opts: {
    systemPrompt: string;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
    collector: Collector;
    timeoutMs: number;
  }) => Promise<string>;
  groqRunner?: (opts: {
    systemPrompt: string;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
    collector: Collector;
    timeoutMs: number;
  }) => Promise<string>;
  timeoutMs?: number;
}

async function defaultGeminiRunner({
  systemPrompt,
  history,
  userMessage,
  collector,
  timeoutMs,
}: {
  systemPrompt: string;
  history: Array<{ role: string; content: string }>;
  userMessage: string;
  collector: Collector;
  timeoutMs: number;
}): Promise<string> {
  if (!serverConfig.gemini.apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const genAI = new GoogleGenerativeAI(serverConfig.gemini.apiKey);
  const model = genAI.getGenerativeModel({ model: serverConfig.gemini.model });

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

  let pending: string | { role: string; parts: Array<{ functionResponse: { name: string; response: { result: unknown } } }> } =
    userMessage;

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
  systemPrompt,
  history,
  userMessage,
  collector,
  timeoutMs,
}: {
  systemPrompt: string;
  history: Array<{ role: string; content: string }>;
  userMessage: string;
  collector: Collector;
  timeoutMs: number;
}): Promise<string> {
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

  const isGptOss = serverConfig.groq.model.includes("gpt-oss");

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const completion = await withTimeout(
      client.chat.completions.create({
        model: serverConfig.groq.model,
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
        args = tc.function?.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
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
  const timeoutMs = deps?.timeoutMs ?? serverConfig.llm.timeoutMs;
  const runGemini = deps?.geminiRunner ?? defaultGeminiRunner;
  const runGroq = deps?.groqRunner ?? defaultGroqRunner;

  const geminiCollector = newCollector();
  try {
    const text = await runGemini({
      systemPrompt,
      history,
      userMessage,
      collector: geminiCollector,
      timeoutMs,
    });
    return buildOutcome(geminiCollector, text, "gemini", startTime);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[LLM] Gemini failed (${sessionId}): ${msg}`);
    if (geminiCollector.toolsCalled.length > 0) {
      throw err;
    }
  }

  const groqCollector = newCollector();
  const text = await runGroq({
    systemPrompt,
    history,
    userMessage,
    collector: groqCollector,
    timeoutMs,
  });
  return buildOutcome(groqCollector, text, "groq", startTime);
}
