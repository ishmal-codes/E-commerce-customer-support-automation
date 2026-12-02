# Vercel Serverless Migration Plan & Audit

## Phase 1 Audit Findings

### 1. Vercel Incompatibilities in the Original Architecture
1. **Long-running Express server (`server.js`)**: Vercel deploys Next.js as stateless serverless functions; `server.js` on port `3001` does not run, and `src/app/api/chat/route.ts` previously proxied to `BACKEND_URL` (`http://localhost:3001`), causing `503 Service Unavailable`.
2. **In-memory `Map` + `setTimeout` TTL (`src/services/session.service.js`, `src/utils/tokenTracker.js`)**: `setTimeout` timers and process-local `Map` state are lost on cold starts and not shared across serverless instances.
3. **Read-only filesystem**: Vercel's deployment filesystem is read-only at runtime except `os.tmpdir()` (`/tmp`).
4. **Unawaited background notifications (`src/services/escalation.service.js`)**: Fire-and-forget promises can be frozen/killed when a serverless handler returns its HTTP response unless scheduled with Next.js `after()`.
5. **Retired external API defaults**:
   - `GEMINI_MODEL` defaulted to `gemini-1.5-flash` (retired).
   - `GROQ_MODEL` defaulted to `llama3-8b-8192` (retired).
   - `SHOPIFY_API_VERSION` defaulted to `2024-01` (retired).
6. **Insecure default `DESK_SECRET`**: `src/lib/desk-auth.ts` and `src/config/index.js` fell back to `"trevolk2026"` when `DESK_SECRET` was unset; must fail closed (`401`/`503`) if `DESK_SECRET` is missing.
7. **CommonJS/ESM mixing & dynamic `docs/` paths**: `src/config/index.js` used `__dirname` to resolve `docs/`, which breaks in Next.js serverless bundles unless `process.cwd()` and `vercel.json` `includeFiles` / `outputFileTracingIncludes` are configured.
8. **Missing `vercel.json`**: No explicit `functions` `maxDuration`/memory, `includeFiles`, security headers, or `/api/*` `Cache-Control: no-store`.

### 2. README vs Actual Code Mismatches
- **README claims:** *"If the Shopify API or Express backend becomes unreachable, the chat widget automatically falls back to the in-memory frontend engine with offline order data."*
  - **Actual code:** `ChatWidget.tsx` has **no** in-memory frontend bot engine; on `!res.ok` it displays an error banner (`"I couldn't reach the support service just now. Your message is still here — try again?"`) with a Retry button.
- **README claims:** Dual-server architecture (Next.js on 3000 + Express on 3001) + PostgreSQL/Drizzle persistence.
  - **Actual code:** Consolidated into a single Next.js Vercel project with `/data` read-only JSON and `/tmp` ephemeral JSON state.
- **Frontend mismatch observed (NOT modified per Hard Constraint #1):**
  - `ChatWidget.tsx` (as of commit `617c4cd`) removed the `pull()` background polling loop for `GET /api/chat?sessionId=...` and shows `demoMode` notice in `desk/page.tsx`. Because `src/components/*` and `src/app/desk/page.tsx` are locked (`ZERO changes to frontend`), `/desk` agent replies are persisted in the `/tmp` storage adapter and returned by `GET /api/chat?sessionId=...`, though `ChatWidget.tsx` will not auto-poll for them without a page/custom event or restoring polling in a future frontend PR.

---

## Phase 2 Migration Plan

### Files to Add
- `scripts/build-data.ts` — converts `docs/*.csv` and `docs/*.txt` into bundled read-only `/data/*.json`.
- `/data/*.json` — `products.json`, `orders.json`, `faq.json`, `policies.json`.
- `src/server/config.ts` — validated env config (no hardcoded `DESK_SECRET`, updated Gemini/Groq/Shopify defaults).
- `src/server/storage.ts` — `StorageAdapter` interface + `TmpJsonStorageAdapter` (atomic temp+rename writes, in-process mutex, lazy TTL cleanup, size caps, swappable for Vercel KV/Blob).
- `src/server/language.ts` — deterministic language/script detector (`english`, `roman_urdu`, `urdu_script`, `mixed`) + localized bot strings + prompt instructions.
- `src/server/knowledgeBase.ts` — loads `/data/*.json` (with `docs/` fallback).
- `src/server/shopify.ts` — Shopify Admin REST lookup with 4s timeout, 429/5xx exponential backoff retry, email/phone verification gate, and `/data/orders.json` fallback.
- `src/server/tools.ts` — all 8 function-calling tools with order verification support.
- `src/server/llm.ts` — Gemini primary + Groq fallback with per-provider timeout, token/cost tracking, and warm KB fallback.
- `src/server/escalation.ts` — keyword + low-confidence matrix + Discord/SMTP notifications.
- `src/server/promptBuilder.ts` — system prompt with language-specific few-shot examples and injection guardrails.
- `src/server/groundingValidator.ts` & `src/server/plainText.ts` — response grounding and plain-text sanitization.
- `src/server/rateLimiter.ts` — best-effort per-instance sliding-window limiter.
- `src/server/chatController.ts` — unified framework-agnostic chat turn handler.
- `vercel.json` — Next.js config, function durations, `includeFiles` for `data/**` & `docs/**`, security headers, `/api/*` `no-store`.
- `DEPLOYMENT.md` — step-by-step Vercel deployment & troubleshooting guide.
- `tests/*.test.ts` — unit & API contract tests (`vitest` or `node --test`).
- `scripts/smoke.sh` — end-to-end curl smoke test script.

### Files to Update
- `src/app/api/chat/route.ts`, `src/app/api/desk/route.ts`, `src/app/api/desk/reply/route.ts`, `src/app/api/desk/resolve/route.ts`, `src/app/api/health/route.ts`
- `src/lib/desk-auth.ts` (constant-time comparison, fail-closed when `DESK_SECRET` unset)
- `src/lib/types.ts` (add `sourcesUsed`, `costMetrics` optional fields)
- `next.config.ts` (include `./data/**/*` and `./docs/**/*`)
- `package.json`, `.env.example`, `README.md`

### Files to Remove
- `src/lib/chat-engine.ts`, `src/types/backend-services.d.ts` (superseded by `src/server/*`)
- Unused runtime DB artifacts if any remain (already removed).

### Risks & Mitigations
- **`/tmp` ephemerality on Vercel:** State is per-instance and lost on cold start; mitigated by clean `StorageAdapter` interface ready for Vercel KV/Blob and graceful handling of missing sessions.
- **Order PII protection:** `get_order_status` requires email or phone verification before returning customer order details.
