/** Shared API types — this is the "contract" the frontend and backend agree on. */

export type Role = "user" | "assistant" | "agent";

/** Structured data the widget can render as an order card. */
export type OrderCard = {
  orderNumber: string;
  status: "processing" | "in_transit" | "delivered";
  statusLabel: string;
  carrier?: string;
  tracking?: string;
  eta?: string;
  placedAt?: string;
  items: { name: string; qty: number }[];
  total: string;
};

export type ChatHistoryTurn = {
  role: "user" | "model";
  content: string;
};

export type DemoChatState = {
  refusalCount?: number;
  awaitingHandoffConfirm?: boolean;
  escalated?: boolean;
  escalationRef?: string | null;
};

export type CostMetrics = {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUSD: number;
  latencyMs: number;
};

/** Response shape for POST /api/chat. */
export type ChatResponse = {
  response: string;
  escalated: boolean;
  /** true only on the exact turn the handoff happened */
  handoffJustHappened?: boolean;
  escalationRef?: string | null;
  quickReplies?: string[];
  orderCard?: OrderCard | null;
  sourcesUsed?: string[];
  costMetrics?: CostMetrics | null;
  demoState?: DemoChatState;
};

export type TranscriptMessage = {
  id: number;
  role: Role;
  content: string;
  createdAt: string;
  orderCard?: OrderCard | null;
};

export type TranscriptResponse = {
  sessionId: string;
  escalated: boolean;
  escalationRef: string | null;
  messages: TranscriptMessage[];
};

export type DeskSession = {
  sessionId: number;
  token: string;
  escalated: boolean;
  escalationRef: string | null;
  escalationReason: string | null;
  escalationStatus: string | null;
  createdAt: string;
  lastMessageAt: string;
  messages: TranscriptMessage[];
};

export type DeskResponse = {
  sessions: DeskSession[];
  stats: {
    totalConversations: number;
    openEscalations: number;
    resolved: number;
  };
  demoMode?: boolean;
  notice?: string;
};
