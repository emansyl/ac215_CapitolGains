#!/usr/bin/env bash
# Smoke-test a built frontend image over HTTP. Usage: scripts/image-smoke.sh <image> [host-port]
# Needs no database, model or trade API: every checked route either avoids them or fails before using them.
set -euo pipefail
IMAGE=${1:?image}; PORT=${2:-3000}; NAME=cg-smoke-$$
RUN_AUTH=()
[[ -z ${SITE_AUTH_CONFIG:-} ]] || RUN_AUTH=(-e SITE_AUTH_REQUIRED=1 -e SITE_AUTH_CONFIG)
docker run ${RUN_AUTH[@]+"${RUN_AUTH[@]}"} -d --name "$NAME" -p "127.0.0.1:$PORT:3000" -e PORT=3000 \
  -e DATABASE_URL=postgresql://none:none@localhost:1/none -e EMBEDDER_URL=http://localhost:1 \
  -e LLM_URL=http://localhost:1 -e TRADE_API_URL= "$IMAGE" >/dev/null
trap 'docker logs "$NAME" >&2 || true; docker rm -f "$NAME" >/dev/null' EXIT
B=http://localhost:$PORT
AUTH=()
http() { curl ${AUTH[@]+"${AUTH[@]}"} "$@"; }
for i in $(seq 1 30); do http -fsS "$B/health" >/dev/null 2>&1 && break; sleep 1; [ "$i" = 30 ] && { echo "never healthy"; exit 1; }; done
fail=0
check() { # description expected actual
  if [ "$2" = "$3" ]; then echo "ok   $1 ($3)"; else echo "FAIL $1: expected $2, got $3"; fail=1; fi; }
code() { http -s -o /dev/null -w '%{http_code}' "$@"; }
H='Accept: text/html'
if [[ -n ${SITE_AUTH_CONFIG:-} ]]; then
  check "unauthenticated API gated" 401 "$(code "$B/api/health")"
  http -fsS -H 'X-Forwarded-Proto: https' "$B/" | grep -q 'type="password"' && echo "ok   root password page" || { echo "FAIL root password page"; fail=1; }
  token=$(printf '%s' "$SITE_AUTH_CONFIG" | node "$(dirname "$0")/site-auth-config.cjs" token)
  # Simulate the trusted TLS terminator on this loopback-only Docker test connection.
  AUTH=(-H "Authorization: Bearer $token" -H 'X-Forwarded-Proto: https')
fi
check "/health" 200 "$(code "$B/health")"
check "/ serves app shell" 200 "$(code -H "$H" "$B/")"
check "/members deep link" 200 "$(code -H "$H" "$B/members")"
check "/members/:id deep link" 200 "$(code -H "$H" "$B/members/example")"
check "/companies/NVDA deep link" 200 "$(code -H "$H" "$B/companies/NVDA?tab=trades")"
http -fsS -H "$H" "$B/members" | grep -q '<title>CapitolGains</title>' && echo "ok   shell title" || { echo "FAIL shell title"; fail=1; }
ASSET=$(http -fsS "$B/members" | grep -oE '/assets/[^"]+\.js' | head -1)
check "built JS asset $ASSET" 200 "$(code "$B$ASSET")"
cache='cache-control: public, max-age=31536000, immutable'
[[ -z ${SITE_AUTH_CONFIG:-} ]] || cache='cache-control: private, no-store'
http -sI "$B$ASSET" | grep -qi "$cache" && echo "ok   asset cache policy" || { echo "FAIL asset cache"; fail=1; }
check "missing asset is 404" 404 "$(code -H "$H" "$B/assets/missing.js")"
check "unknown API is 404" 404 "$(code -H "$H" "$B/api/unknown")"
check "unknown API is JSON" not_found "$(http -s "$B/api/unknown" | sed -E 's/.*"code":"([^"]+)".*/\1/')"
expected_config='{"demo_data":false}'
[[ -z ${SITE_AUTH_CONFIG:-} ]] || expected_config='{"demo_data":false,"auth_enabled":true}'
check "/api/config demo off" "$expected_config" "$(http -s "$B/api/config")"
J='Content-Type: application/json'
check "invalid JSON 400" 400 "$(code -X POST -H "$J" -d '{' "$B/api/ask")"
check "empty query 400 (ask)" 400 "$(code -X POST -H "$J" -d '{"query":"  "}' "$B/api/ask")"
check "empty query 400 (stream)" 400 "$(code -X POST -H "$J" -d '{"query":"  "}' "$B/api/ask/stream")"
check "empty query 400 (search)" 400 "$(code -X POST -H "$J" -d '{"query":"  "}' "$B/api/search")"
check "members unconfigured 503" 503 "$(code "$B/api/members")"
check "/api/health 200 while upstreams are down" 200 "$(code "$B/api/health")"
check "/api/health degraded" degraded "$(http -s "$B/api/health" | sed -E 's/.*"status":"([a-z]+)".*/\1/')"
check "/api/openapi.json shipped" 200 "$(code "$B/api/openapi.json")"
http -sI -H "$H" "$B/members" | grep -qi '^content-security-policy:' && echo "ok   CSP header" || { echo "FAIL CSP header"; fail=1; }
http -sI -H "$H" "$B/members" | grep -qi '^x-content-type-options: nosniff' && echo "ok   nosniff header" || { echo "FAIL nosniff header"; fail=1; }
check "no source maps shipped" 404 "$(code "$B$ASSET.map")"
check "no vite in runtime" absent "$(docker exec "$NAME" sh -c 'test -d node_modules/vite && echo present || echo absent')"
exit $fail
