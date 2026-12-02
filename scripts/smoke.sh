#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:3099}"
DESK_SECRET="${DESK_SECRET:-}"

echo "==> 1. GET /api/health"
curl -sf "$BASE_URL/api/health" | cat
echo ""

echo "==> 2. GET /favicon.ico"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/favicon.ico")
echo "Status: $STATUS"
test "$STATUS" = "200"

echo "==> 3. POST /api/chat (English FAQ)"
curl -sf -X POST "$BASE_URL/api/chat" \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"smoke_en","message":"What is your return policy?"}' | cat
echo ""

echo "==> 4. POST /api/chat (Roman Urdu Order Status)"
curl -sf -X POST "$BASE_URL/api/chat" \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"smoke_ru","message":"Mera order #10240 kahan hai?"}' | cat
echo ""

echo "==> 5. POST /api/chat (Mixed Return Question)"
curl -sf -X POST "$BASE_URL/api/chat" \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"smoke_mix","message":"Return policy kya hai if product arrives damaged?"}' | cat
echo ""

echo "==> 6. POST /api/chat (Escalation Trigger)"
curl -sf -X POST "$BASE_URL/api/chat" \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"smoke_esc","message":"I want to speak to a human agent about a refund"}' | cat
echo ""

if [ -n "$DESK_SECRET" ]; then
  echo "==> 7. GET /api/desk"
  curl -sf -H "x-desk-secret: $DESK_SECRET" "$BASE_URL/api/desk" | cat
  echo ""
fi

echo "Smoke tests finished."
