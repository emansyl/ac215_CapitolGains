#!/usr/bin/env bash
# Smoke test a running trade-matcher API (local or Cloud Run): health, a /match, and /trades. Exits non-zero on failure.
#   ./smoke_test.sh http://localhost:8080
#   ./smoke_test.sh https://trade-matcher-api-xxxx-uc.a.run.app
set -euo pipefail
URL="${1:?usage: smoke_test.sh <base url>}"
for i in $(seq 1 30); do  # cold start: wait until the model (or at least the rule baseline) is up
  health=$(curl -fsS "$URL/health" || true)
  status=$(echo "$health" | python3 -c "import json,sys; print(json.load(sys.stdin).get('status',''))" 2>/dev/null || true)
  [ "$status" = ok ] || [ "$status" = degraded ] && break
  sleep 5
done
echo '```'
echo "GET /health -> $health"
match=$(curl -fsS -X POST "$URL/match" -H 'Content-Type: application/json' \
  -d '{"asset_text": "SP Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"}')
echo "POST /match (explicit) -> $match"
echo "$match" | grep -q '"ticker":"AAPL"'
hard=$(curl -fsS -X POST "$URL/match" -H 'Content-Type: application/json' \
  -d '{"asset_text": "Microsoft Corporation - Common Stock", "asset_type_code": "ST"}')
echo "POST /match (no ticker) -> $hard"
echo "$hard" | grep -q '"ticker"'
trades=$(curl -fsS "$URL/trades/AAPL?limit=2")
echo "GET /trades/AAPL?limit=2 -> ${trades:0:400}"
echo '```'
echo "smoke test passed"
