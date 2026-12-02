declare module "@/config" {
  export const config: {
    store: { name: string; shortName: string; supportEmail: string };
    session: { maxTurns: number; ttlMs: number };
  };
}

declare module "@/services/knowledgeBase.service" {
  export function initKnowledgeBase(): unknown;
  export function getFullKnowledgeBase(): {
    shippingPolicy: string;
    returnsPolicy: string;
    faqEntries: Array<{ id: number; question: string; answer: string; keywords: string[] }>;
    products: Array<{ title: string; handle: string; [key: string]: unknown }>;
  };
}

declare module "@/services/orderLookup.service" {
  export function initOrderData(): unknown[];
}

declare module "@/services/llm.service" {
  export interface AgentTurnResult {
    text: string;
    providerUsed: string;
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

  export function generateAgentResponse(opts: {
    sessionId: string;
    systemPrompt: string;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
  }): Promise<AgentTurnResult>;
}

declare module "@/services/escalation.service" {
  export function detectEscalation(
    userMessage: string,
    llmResponse?: string,
    forceEscalate?: boolean,
    forceReason?: string,
  ): { shouldEscalate: boolean; reason: string };

  export function sendEscalationNotification(data: {
    sessionId: string;
    userMessage: string;
    reason: string;
    customerEmail?: string | null;
    llmResponse?: string;
  }): Promise<void>;
}

declare module "@/utils/groundingValidator" {
  export function validateGrounding(
    responseText: string,
    grounding: { contextText: string; products: Array<{ title: string }> },
  ): { ok: boolean; violations: string[] };
}

declare module "@/utils/promptBuilder" {
  export const REFUSAL_PHRASE: string;
  export function buildSystemPrompt(): string;
}

declare module "@/utils/plainText" {
  export function stripMarkdown(text: string): string;
}
