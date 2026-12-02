# 🛍️ E-Commerce AI Customer Support Automation (Trevolk Demo)

A single-project **Next.js 16 + React 19** application deployed on **Vercel** with in-process serverless API routes, **Gemini** (primary) + **Groq** (fallback) function-calling AI, **Shopify Admin REST API** integration with bundled JSON fallback, multilingual support (English, Roman Urdu, Urdu script, and mixed), and an agent console at `/desk`.

---

## ✨ Key Capabilities

- **Single Vercel Deployment:** Frontend storefront, floating `ChatWidget`, `/desk` agent console, and all `/api/*` routes run in one Next.js project — no separate Express server or database required.
- **Multilingual Support (`src/server/language.ts`):** Automatically detects English, Roman Urdu, Urdu script, and mixed messages per turn and replies in the matching language/script with a warm, respectful tone.
- **Dual-LLM Failover (`src/server/llm.ts`):** Gemini primary with automatic fallback to Groq (`openai/gpt-oss-120b`), per-provider timeouts, token/cost tracking, and a grounded knowledge-base fallback if all providers fail.
- **8 Function-Calling Tools (`src/server/tools.ts`):**
  - `search_products`, `get_product_details`, `get_highest_priced_product`, `get_lowest_priced_product`, `get_products_in_stock`
  - `get_order_status` (Shopify Admin REST API with 4s timeout + 429/5xx retry → `/data/orders.json` fallback; requires email or phone verification)
  - `get_policy` (shipping, returns, FAQ)
  - `get_store_info`
- **Ephemeral `/tmp` Storage Adapter (`src/server/storage.ts`):** Atomic JSON writes with in-process mutex, size caps, and lazy TTL cleanup (no background timers), easily swappable for Vercel KV/Blob.
- **Escalation & Notifications (`src/server/escalation.ts`):** Keyword & low-confidence detection with non-blocking Discord/SMTP alerts scheduled via Next.js `after()`.

---

## 🚀 Local Quickstart

```bash
npm install
cp .env.example .env   # Fill in GEMINI_API_KEY, GROQ_API_KEY, DESK_SECRET
npm run build:data     # Generates /data/*.json from docs/
npm run dev            # Starts Next.js frontend + /api/* on http://localhost:3000
```

*(Optional legacy Express dev server: `npm run server`, not used in Vercel production.)*

---

## 🧪 Verification & Tests

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Vercel deployment steps and [docs/API_CONTRACT.md](./docs/API_CONTRACT.md) for locked endpoint contracts.
