import fs from "node:fs";
import path from "node:path";

export function resolveDataDir(): string {
  const dataDir = path.join(process.cwd(), "data");
  if (fs.existsSync(dataDir)) return dataDir;
  return path.resolve(__dirname, "../../data");
}

export function resolveDocsDir(): string {
  const docsDir = path.join(process.cwd(), "docs");
  if (fs.existsSync(docsDir)) return docsDir;
  return path.resolve(__dirname, "../../docs");
}

export const serverConfig = {
  store: {
    name: process.env.STORE_NAME || "Trevolk Apple Store",
    shortName: process.env.STORE_SHORT_NAME || "Trevolk",
    supportEmail: process.env.STORE_SUPPORT_EMAIL || "support@trevolk.shop",
  },
  nodeEnv: process.env.NODE_ENV || "development",
  isDev: (process.env.NODE_ENV || "development") === "development",
  allowedOrigins: (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  shopify: {
    storeDomain: process.env.SHOPIFY_STORE_DOMAIN || "",
    adminApiToken: process.env.SHOPIFY_ADMIN_API_TOKEN || "",
    apiVersion: process.env.SHOPIFY_API_VERSION || "2026-01",
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || "",
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  },
  groq: {
    apiKey: process.env.GROQ_API_KEY || "",
    model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
  },
  llm: {
    timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || "12000", 10) || 12000,
  },
  escalation: {
    discord: {
      enabled: process.env.DISCORD_WEBHOOK_ENABLED === "true",
      webhookUrl: process.env.DISCORD_WEBHOOK_URL || "",
    },
    email: {
      enabled: process.env.EMAIL_ENABLED === "true",
      smtpHost: process.env.SMTP_HOST || "smtp.gmail.com",
      smtpPort: parseInt(process.env.SMTP_PORT || "587", 10) || 587,
      smtpSecure: process.env.SMTP_SECURE === "true",
      smtpUser: process.env.SMTP_USER || "",
      smtpPass: process.env.SMTP_PASS || "",
      notifyEmails: (process.env.ESCALATION_NOTIFY_EMAILS || "")
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean),
      fromEmail: process.env.ESCALATION_FROM_EMAIL || "noreply@trevolk.com",
    },
  },
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || "60000", 10) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX || "30", 10) || 30,
  },
  session: {
    maxTurns: parseInt(process.env.SESSION_MAX_TURNS || "20", 10) || 20,
    ttlMs: parseInt(process.env.SESSION_TTL_MS || "1800000", 10) || 1_800_000,
  },
  desk: {
    // No insecure hardcoded fallback: empty string causes fail-closed 401
    secret: process.env.DESK_SECRET || "",
  },
  paths: {
    data: resolveDataDir(),
    docs: resolveDocsDir(),
  },
} as const;
