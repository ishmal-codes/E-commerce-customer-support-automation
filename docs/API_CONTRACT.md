# API Contract (Locked to Frontend Expectations)

This document records the exact HTTP request/response shapes, headers, status codes, and behaviors expected by the frontend (`src/components/ChatWidget.tsx` and `src/app/desk/page.tsx`).

---

## 1. `POST /api/chat`

### Request
- **Headers:** `Content-Type: application/json`
- **Body:**
  ```json
  {
    "message": "string (required, trimmed 1..1500 chars)",
    "sessionId": "string (required, e.g. s_<uuid>)",
    "history": [{ "role": "user | model", "content": "string" }],
    "demoState": {
      "refusalCount": 0,
      "awaitingHandoffConfirm": false,
      "escalated": false,
      "escalationRef": null
    }
  }
  ```
  - `history` and `demoState` are optional; when omitted, the server loads session history and state from the storage adapter.

### Responses
- **`200 OK`:**
  ```json
  {
    "response": "string",
    "escalated": false,
    "handoffJustHappened": false,
    "escalationRef": "ESC-1001 | null",
    "quickReplies": ["Track my order", "Shipping times"],
    "orderCard": null,
    "sourcesUsed": ["tool:get_order_status", "groq"],
    "costMetrics": {
      "provider": "gemini | groq",
      "model": "string",
      "inputTokens": 0,
      "outputTokens": 0,
      "totalTokens": 0,
      "estimatedCostUSD": 0,
      "latencyMs": 0
    },
    "demoState": {
      "refusalCount": 0,
      "awaitingHandoffConfirm": false,
      "escalated": false,
      "escalationRef": null
    }
  }
  ```
- **`400 Bad Request`:** `{ "error": "string" }` (invalid JSON, missing `message`, missing `sessionId`, or `message.length > 1500`)
- **`429 Too Many Requests`:** `{ "error": "string", "retryAfter": 60 }` (per-instance best-effort rate limit)
- **`503 Service Unavailable`:** `{ "error": "string" }` — `ChatWidget.tsx` catches `!res.ok` and displays `"I couldn't reach the support service just now. Your message is still here — try again?"` with a Retry action that re-sends the failed message.

---

## 2. `GET /api/chat?sessionId=<token>`

### Request
- **Query:** `sessionId` (required)

### Responses
- **`200 OK`:**
  ```json
  {
    "sessionId": "string",
    "escalated": false,
    "escalationRef": "string | null",
    "messages": [
      {
        "id": 1,
        "role": "user | assistant | agent",
        "content": "string",
        "createdAt": "ISO-8601 string",
        "orderCard": null
      }
    ]
  }
  ```
- **`400 Bad Request`:** `{ "error": "sessionId is required." }`

---

## 3. `GET /api/desk`

### Request
- **Headers:** `x-desk-secret: <DESK_SECRET>`
- **Cache:** `no-store`

### Responses
- **`401 Unauthorized`:** `{ "error": "Unauthorized" }` (when `x-desk-secret` is missing, wrong, or `DESK_SECRET` is not configured)
- **`200 OK`:**
  ```json
  {
    "sessions": [
      {
        "sessionId": 1,
        "token": "string",
        "escalated": true,
        "escalationRef": "ESC-1001",
        "escalationReason": "string | null",
        "escalationStatus": "open | resolved | null",
        "createdAt": "ISO-8601 string",
        "lastMessageAt": "ISO-8601 string",
        "messages": [
          {
            "id": 1,
            "role": "user | assistant | agent",
            "content": "string",
            "createdAt": "ISO-8601 string",
            "orderCard": null
          }
        ]
      }
    ],
    "stats": {
      "totalConversations": 0,
      "openEscalations": 0,
      "resolved": 0
    }
  }
  ```

---

## 4. `POST /api/desk/reply`

### Request
- **Headers:** `Content-Type: application/json`, `x-desk-secret: <DESK_SECRET>`
- **Body:** `{ "sessionId": 1, "message": "string (1..1500)" }`

### Responses
- **`401 Unauthorized`:** `{ "error": "Unauthorized" }`
- **`400 Bad Request`:** `{ "error": "string" }`
- **`404 Not Found`:** `{ "error": "Session not found." }`
- **`200 OK`:** `{ "ok": true }`

---

## 5. `POST /api/desk/resolve`

### Request
- **Headers:** `Content-Type: application/json`, `x-desk-secret: <DESK_SECRET>`
- **Body:** `{ "sessionId": 1 }`

### Responses
- **`401 Unauthorized`:** `{ "error": "Unauthorized" }`
- **`400 Bad Request`:** `{ "error": "sessionId is required." }`
- **`404 Not Found`:** `{ "error": "Session not found." }`
- **`200 OK`:** `{ "ok": true }`

---

## 6. `GET /api/health`

### Responses
- **`200 OK`:**
  ```json
  {
    "ok": true,
    "mode": "serverless-tmp",
    "storage": "tmp-json",
    "integrations": {
      "geminiConfigured": true,
      "groqConfigured": true,
      "shopifyConfigured": false,
      "discordConfigured": false,
      "emailConfigured": false,
      "deskSecretConfigured": true
    },
    "knowledgeBase": {
      "loaded": true,
      "faqEntries": 15,
      "products": 15
    },
    "timestamp": "ISO-8601 string"
  }
  ```
