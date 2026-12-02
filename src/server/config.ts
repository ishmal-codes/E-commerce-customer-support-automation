import fs from "node:fs";
import path from "node:path";

export function cleanEnv(val: string | undefined, fallback = ""): string {
  const cleaned = (val ?? "").trim().replace(/^['"]|['"]$/g, "").trim();
  return cleaned || fallback;
}

export function parseModelList(primary: string | undefined, fallbacks: string | undefined, defaults: string[]): string[] {
  const items = [
    ...cleanEnv(primary).split(","),
    ...cleanEnv(fallbacks).split(","),
    ...defaults,
  ]
    .map((s) => s.trim().replace(/^['"]|['"]$/g, "").trim())
    .filter(Boolean);
  return [...new Set(items)];
}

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

// Vercel Hobby maxDuration is 60s (with Fluid Compute). Cap total LLM budget at ~70% (42s),
// and per-provider budget at 18s so failover to the second provider can still complete.
const ROUTE_MAX_DURATION_MS = 60_000;
const TOTAL_LLM_BUDGET_MS = Math.floor(ROUTE_MAX_DURATION_MS * 0.7); // 42,000 ms
const MAX_PER_PROVIDER_TIMEOUT_MS = 18_000;

export function computeProviderTimeoutMs(rawEnvTimeout: string | undefined): number {
  const requested = parseInt(cleanEnv(rawEnvTimeout, "12000"), 10);
  const base = Number.isFinite(requested) && requested > 0 ? requested : 12_000;
  return Math.min(base, MAX_PER_PROVIDER_TIMEOUT_MS, Math.floor(TOTAL_LLM_BUDGET_MS / 2));
}

const geminiModels = parseModelList(
  process.env.GEMINI_MODEL,
  process.env.GEMINI_MODEL_FALLBACKS,
  ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash"],
);

const groqModels = parseModelList(
  process.env.GROQ_MODEL,
  process.env.GROQ_MODEL_FALLBACKS,
  ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
);

export const serverConfig = {
  store: {
    name: cleanEnv(process.env.STORE_NAME, "Trevolk Apple Store"),
    shortName: cleanEnv(process.env.STORE_SHORT_NAME, "Trevolk"),
    supportEmail: cleanEnv(process.env.STORE_SUPPORT_EMAIL, "support@trevolk.shop"),
  },
  nodeEnv: cleanEnv(process.env.NODE_ENV, "development"),
  isDev: cleanEnv(process.env.NODE_ENV, "development") === "development",
  allowedOrigins: cleanEnv(process.env.ALLOWED_ORIGINS)
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  shopify: {
    storeDomain: cleanEnv(process.env.SHOPIFY_STORE_DOMAIN),
    adminApiToken: cleanEnv(process.env.SHOPIFY_ADMIN_API_TOKEN),
    apiVersion: cleanEnv(process.env.SHOPIFY_API_VERSION, "2026-01"),
  },
  gemini: {
    apiKey: cleanEnv(process.env.GEMINI_API_KEY),
    model: geminiModels[0]!,
    models: geminiModels,
  },
  groq: {
    apiKey: cleanEnv(process.env.GROQ_API_KEY),
    model: groqModels[0]!,
    models: groqModels,
  },
  llm: {
    timeoutMs: computeProviderTimeoutMs(process.env.LLM_TIMEOUT_MS),
    totalBudgetMs: TOTAL_LLM_BUDGET_MS,
  },
  escalation: {
    discord: {
      enabled: cleanEnv(process.env.DISCORD_WEBHOOK_ENABLED) === "true",
      webhookUrl: cleanEnv(process.env.DISCORD_WEBHOOK_URL),
    },
    email: {
      enabled: cleanEnv(process.env.EMAIL_ENABLED) === "true",
      smtpHost: cleanEnv(process.env.SMTP_HOST, "smtp.gmail.com"),
      smtpPort: parseInt(cleanEnv(process.env.SMTP_PORT, "587"), 10) || 587,
      smtpSecure: cleanEnv(process.env.SMTP_SECURE) === "true",
      smtpUser: cleanEnv(process.env.SMTP_USER),
      smtpPass: cleanEnv(process.env.SMTP_PASS),
      notifyEmails: cleanEnv(process.env.ESCALATION_NOTIFY_EMAILS)
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean),
      fromEmail: cleanEnv(process.env.ESCALATION_FROM_EMAIL, "noreply@trevolk.com"),
    },
  },
  rateLimit: {
    windowMs: parseInt(cleanEnv(process.env.RATE_LIMIT_WINDOW_MS, "60000"), 10) || 60_000,
    max: parseInt(cleanEnv(process.env.RATE_LIMIT_MAX, "30"), 10) || 30,
  },
  session: {
    maxTurns: parseInt(cleanEnv(process.env.SESSION_MAX_TURNS, "20"), 10) || 20,
    ttlMs: parseInt(cleanEnv(process.env.SESSION_TTL_MS, "1800000"), 10) || 1_800_000,
  },
  desk: {
    // No insecure hardcoded fallback: empty string causes fail-closed 401
    secret: cleanEnv(process.env.DESK_SECRET),
  },
  paths: {
    data: resolveDataDir(),
    docs: resolveDocsDir(),
  },
} as const;
