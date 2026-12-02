import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OrderCard, Role } from "@/lib/types";

export interface StoredMessage {
  id: number;
  role: Role;
  content: string;
  createdAt: string;
  orderCard?: OrderCard | null;
}

export interface StoredSession {
  sessionId: number;
  token: string;
  escalated: boolean;
  escalationRef: string | null;
  escalationReason: string | null;
  escalationStatus: "open" | "resolved" | null;
  refusalCount: number;
  awaitingHandoffConfirm: boolean;
  createdAt: string;
  lastMessageAt: string;
  messages: StoredMessage[];
}

interface StoreFile {
  nextSessionId: number;
  nextMessageId: number;
  sessions: StoredSession[];
}

export interface StorageAdapter {
  readonly mode: string;
  getSessionByToken(token: string): Promise<StoredSession | null>;
  getSessionById(sessionId: number): Promise<StoredSession | null>;
  getOrCreateSession(token: string): Promise<StoredSession>;
  appendMessage(
    token: string,
    role: Role,
    content: string,
    orderCard?: OrderCard | null,
  ): Promise<StoredSession>;
  updateSession(
    token: string,
    updates: Partial<
      Pick<
        StoredSession,
        | "escalated"
        | "escalationRef"
        | "escalationReason"
        | "escalationStatus"
        | "refusalCount"
        | "awaitingHandoffConfirm"
      >
    >,
  ): Promise<StoredSession | null>;
  listSessions(limit?: number): Promise<StoredSession[]>;
}

const DEFAULT_MAX_MESSAGES_PER_SESSION = 50;
const DEFAULT_MAX_SESSIONS = 100;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

export class TmpJsonStorageAdapter implements StorageAdapter {
  readonly mode = "tmp-json";
  private readonly filePath: string;
  private readonly ttlMs: number;
  private readonly maxMessages: number;
  private readonly maxSessions: number;
  private mutex: Promise<void> = Promise.resolve();

  constructor(opts?: {
    filePath?: string;
    ttlMs?: number;
    maxMessages?: number;
    maxSessions?: number;
  }) {
    this.filePath =
      opts?.filePath || path.join(os.tmpdir(), "trevolk-support-state.json");
    this.ttlMs = opts?.ttlMs ?? DEFAULT_TTL_MS;
    this.maxMessages = opts?.maxMessages ?? DEFAULT_MAX_MESSAGES_PER_SESSION;
    this.maxSessions = opts?.maxSessions ?? DEFAULT_MAX_SESSIONS;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    this.mutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private readStoreSync(): StoreFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { nextSessionId: 1, nextMessageId: 1, sessions: [] };
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (!parsed || !Array.isArray(parsed.sessions)) {
        return { nextSessionId: 1, nextMessageId: 1, sessions: [] };
      }
      return {
        nextSessionId: typeof parsed.nextSessionId === "number" ? parsed.nextSessionId : 1,
        nextMessageId: typeof parsed.nextMessageId === "number" ? parsed.nextMessageId : 1,
        sessions: parsed.sessions,
      };
    } catch {
      // Corrupt or unreadable /tmp file must never crash the app; start clean
      return { nextSessionId: 1, nextMessageId: 1, sessions: [] };
    }
  }

  private pruneLazy(store: StoreFile): StoreFile {
    const cutoff = Date.now() - this.ttlMs;
    const active = store.sessions.filter((s) => {
      const ts = new Date(s.lastMessageAt || s.createdAt).getTime();
      return Number.isFinite(ts) ? ts >= cutoff : true;
    });
    active.sort(
      (a, b) =>
        new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
    );
    return {
      ...store,
      sessions: active.slice(0, this.maxSessions),
    };
  }

  private async writeAtomic(store: StoreFile): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmpFile = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}.tmp`;
    await fs.promises.writeFile(tmpFile, JSON.stringify(store), "utf8");
    await fs.promises.rename(tmpFile, this.filePath);
  }

  async getSessionByToken(token: string): Promise<StoredSession | null> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      return store.sessions.find((s) => s.token === token) ?? null;
    });
  }

  async getSessionById(sessionId: number): Promise<StoredSession | null> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      return store.sessions.find((s) => s.sessionId === sessionId) ?? null;
    });
  }

  async getOrCreateSession(token: string): Promise<StoredSession> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      const existing = store.sessions.find((s) => s.token === token);
      if (existing) return existing;

      const now = new Date().toISOString();
      const created: StoredSession = {
        sessionId: store.nextSessionId++,
        token,
        escalated: false,
        escalationRef: null,
        escalationReason: null,
        escalationStatus: null,
        refusalCount: 0,
        awaitingHandoffConfirm: false,
        createdAt: now,
        lastMessageAt: now,
        messages: [],
      };
      store.sessions.unshift(created);
      await this.writeAtomic(this.pruneLazy(store));
      return created;
    });
  }

  async appendMessage(
    token: string,
    role: Role,
    content: string,
    orderCard?: OrderCard | null,
  ): Promise<StoredSession> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      let session = store.sessions.find((s) => s.token === token);
      const now = new Date().toISOString();

      if (!session) {
        session = {
          sessionId: store.nextSessionId++,
          token,
          escalated: false,
          escalationRef: null,
          escalationReason: null,
          escalationStatus: null,
          refusalCount: 0,
          awaitingHandoffConfirm: false,
          createdAt: now,
          lastMessageAt: now,
          messages: [],
        };
        store.sessions.unshift(session);
      }

      session.messages.push({
        id: store.nextMessageId++,
        role,
        content,
        createdAt: now,
        orderCard: orderCard ?? null,
      });
      if (session.messages.length > this.maxMessages) {
        session.messages = session.messages.slice(-this.maxMessages);
      }
      session.lastMessageAt = now;

      await this.writeAtomic(store);
      return session;
    });
  }

  async updateSession(
    token: string,
    updates: Partial<
      Pick<
        StoredSession,
        | "escalated"
        | "escalationRef"
        | "escalationReason"
        | "escalationStatus"
        | "refusalCount"
        | "awaitingHandoffConfirm"
      >
    >,
  ): Promise<StoredSession | null> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      const session = store.sessions.find((s) => s.token === token);
      if (!session) return null;

      Object.assign(session, updates);
      session.lastMessageAt = new Date().toISOString();
      await this.writeAtomic(store);
      return session;
    });
  }

  async listSessions(limit = 50): Promise<StoredSession[]> {
    return this.withLock(async () => {
      const store = this.pruneLazy(this.readStoreSync());
      return store.sessions.slice(0, limit);
    });
  }
}

let defaultAdapter: StorageAdapter | null = null;

/** Swap this factory to use Vercel KV / Blob without touching any callers. */
export function getStorageAdapter(): StorageAdapter {
  if (!defaultAdapter) {
    defaultAdapter = new TmpJsonStorageAdapter();
  }
  return defaultAdapter;
}
