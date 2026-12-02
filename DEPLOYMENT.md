# Vercel Deployment Guide

## 1. Import Project in Vercel
1. Push your repository to GitHub (`main` branch).
2. Open [Vercel Dashboard](https://vercel.com/new) → **Import Git Repository** → select `ishmal-codes/E-commerce-customer-support-automation`.
3. **Framework Preset:** `Next.js` (auto-detected via `vercel.json`).
4. **Build Command:** `npm run build` (automatically runs `scripts/build-data.ts` to generate `/data/*.json` before `next build`).
5. **Output Directory:** `.next` (default).
6. **Region:** Choose a region close to your users / Shopify store (e.g. `iad1` or `sin1` / `bom1`).

---

## 2. Configure Environment Variables
Add these in **Vercel Project → Settings → Environment Variables** (for **Production** and **Preview**):

### Required
- `GEMINI_API_KEY` — Google AI Studio API key (Primary LLM)
- `GROQ_API_KEY` — Groq Console API key (Fallback LLM)
- `DESK_SECRET` — Strong password for `/desk` agent console (fails closed with `401` if missing)

### Recommended
- `GEMINI_MODEL` = `gemini-3.5-flash-lite`
- `GEMINI_MODEL_FALLBACKS` = `gemini-3.8-flash,gemini-2.5-flash`
- `GROQ_MODEL` = `openai/gpt-oss-120b`
- `GROQ_MODEL_FALLBACKS` = `openai/gpt-oss-20b,qwen/qwen3.8-27b`
- `LLM_TIMEOUT_MS` = `12000` (capped at `18000` ms per provider so failover fits inside Vercel Hobby's `60s` `maxDuration`)
- `SHOPIFY_API_VERSION` = `2026-01`

### Optional Integrations
- `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_API_TOKEN` (if omitted, orders fall back to `/data/orders.json`)
- `STORE_NAME`, `STORE_SHORT_NAME`, `STORE_SUPPORT_EMAIL`
- `ALLOWED_ORIGINS` (comma-separated origins if embedding `/api/*` cross-origin)
- `DISCORD_WEBHOOK_ENABLED`, `DISCORD_WEBHOOK_URL`
- `EMAIL_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `ESCALATION_NOTIFY_EMAILS`, `ESCALATION_FROM_EMAIL`

---

## 3. Verify After Deployment
```bash
# 1. Health & integration flags
curl -s https://YOUR_DOMAIN.vercel.app/api/health | jq .

# 2. Chat endpoint (English FAQ)
curl -s -X POST https://YOUR_DOMAIN.vercel.app/api/chat \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"verify_1","message":"What is your return policy?"}' | jq .

# 3. Chat endpoint (Roman Urdu)
curl -s -X POST https://YOUR_DOMAIN.vercel.app/api/chat \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"verify_2","message":"Mera order #10240 kahan hai?"}' | jq .
```

---

## 4. LLM Troubleshooting
- **Inspect `/api/health`:** Check the `llm` object (`gemini.configured`, `gemini.lastError`, `groq.configured`, `groq.lastError`). Error categories (`missing_key`, `invalid_key`, `model_not_found`, `rate_limited`, `timeout`, `bad_request`, `network`) tell you why a provider failed without exposing keys.
- **Test keys & models locally:** Run `npx tsx scripts/diagnose-llm.ts` to list available models on your Groq/Gemini keys and test a minimal tool-enabled completion.
- **Hobby plan timeout limits:** `vercel.json` sets `maxDuration: 60` for `/api/chat`. `serverConfig.llm.timeoutMs` caps each provider's budget at `18000` ms so Gemini -> Groq failover completes well inside the 60s limit.

---

## 5. Troubleshooting
- **Timeouts (`504` / `503`):** `vercel.json` sets `maxDuration: 60` for `/api/chat`. If Groq/Gemini cold-starts slowly, increase `LLM_TIMEOUT_MS` to `15000`.
- **Cold-start state loss on `/desk`:** Writable session state uses `os.tmpdir()` (`/tmp`) per serverless instance, which resets on cold starts. For durable cross-instance state, swap `getStorageAdapter()` in `src/server/storage.ts` to Vercel KV or Vercel Blob.
- **429 Rate Limits:** `src/server/rateLimiter.ts` is best-effort per warm instance; adjust `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MS` if needed.
- **401 on `/desk`:** Ensure `DESK_SECRET` is set in Vercel Environment Variables and matches the password entered at `/desk`.
