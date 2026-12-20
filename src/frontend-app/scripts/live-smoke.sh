#!/usr/bin/env bash
# Read-only smoke test of a deployed frontend-app, for right after a deploy.
#   Usage: scripts/live-smoke.sh <base_url>      e.g. scripts/live-smoke.sh https://frontend-app-64dmk7w5la-uc.a.run.app
# Every request is a GET (no questions are asked, so no model time is spent). Each check retries with backoff so a
# Cloud Run cold start (scale from zero) is not a failure. Exits non-zero if any check fails.
# Env: SMOKE_ATTEMPTS (default 6), SMOKE_TIMEOUT seconds per request (default 20), SMOKE_TICKER (default MSFT).
set -uo pipefail
BASE=${1:?usage: live-smoke.sh <base_url>}
BASE=${BASE%/}
ATTEMPTS=${SMOKE_ATTEMPTS:-6}
TIMEOUT=${SMOKE_TIMEOUT:-20}
TICKER=${SMOKE_TICKER:-MSFT}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
fail=0
# Signed CLI sessions avoid copying the shared password into GitHub secrets or skipping protected API checks.
AUTH=()
if [[ -n ${SITE_AUTH_TOKEN:-} ]]; then
  [[ $BASE == https://* || $BASE == http://127.0.0.1:* || $BASE == http://localhost:* ]] || { echo 'Refusing to send auth over public HTTP.' >&2; exit 1; }
  AUTH=(-H "Authorization: Bearer $SITE_AUTH_TOKEN")
fi

# fetch <name> <path> [accept]: GET with retries; leaves status in $TMP/<name>.code, body in .body, headers in .headers
fetch() {
  local name=$1 path=$2 accept=${3:-application/json} delay=2 code=000
  for ((i = 1; i <= ATTEMPTS; i++)); do
    code=$(curl -sS -o "$TMP/$name.body" -D "$TMP/$name.headers" -w '%{http_code}' --max-time "$TIMEOUT" \
      ${AUTH[@]+"${AUTH[@]}"} -H "Accept: $accept" "$BASE$path" 2>"$TMP/$name.err") || code=000
    # Retry only what a cold start or a restart produces: no answer, 429, 5xx.
    if [[ $code != 000 && $code != 429 && $code != 5* ]]; then break; fi
    if ((i < ATTEMPTS)); then echo "     $path -> $code, retry $i/$((ATTEMPTS - 1)) in ${delay}s" >&2; sleep "$delay"; delay=$((delay * 2 > 20 ? 20 : delay * 2)); fi
  done
  echo "$code" >"$TMP/$name.code"
}
check() { # description, condition (evaluated)
  if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi
}
code() { cat "$TMP/$1.code"; }
body() { cat "$TMP/$1.body"; }
header() { grep -i "^$2:" "$TMP/$1.headers" | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ //'; }

echo "Smoke testing $BASE"
fetch liveness /health
check "/health answers 200 (cold start allowed)" '[[ $(code liveness) == 200 ]] && body liveness | grep -q "\"status\":\"ok\""'

# Prefer the richer /api/health (version + upstreams) when the deployed build has it; older builds only have /health.
fetch health /api/health
if [[ $(code health) == 200 ]]; then
  check "/api/health reports a version" 'body health | grep -q "\"version\":\""'
  status=$(body health | sed -nE 's/.*"status":"([a-z]+)".*/\1/p')
  echo "     /api/health status=$status: $(body health | head -c 400)"
  check "/api/health upstreams all reachable" '[[ $status == ok ]]'
else
  echo "skip /api/health not deployed (HTTP $(code health)); /health checked instead"
fi

fetch shell / text/html
check "/ serves the app shell" '[[ $(code shell) == 200 ]] && body shell | grep -q "<div id=\"root\">"'
# Builds that serve /api/health also send security headers; older builds have neither, so only check them together.
if [[ $(code health) == 200 ]]; then
  check "security headers on the app shell (CSP, nosniff)" '[[ -n $(header shell content-security-policy) && $(header shell x-content-type-options) == nosniff ]]'
else
  echo "skip security headers (deployed build predates them)"
fi
ASSET=$(body shell | grep -oE '/assets/[^"]+\.js' | head -1)
if [[ -n $ASSET ]]; then
  fetch asset "$ASSET" '*/*'
  check "built JS asset $ASSET" '[[ $(code asset) == 200 ]]'
else
  check "app shell links a built JS asset" false
fi

fetch deeplink "/companies/$TICKER?tab=trades" text/html
check "deep link /companies/$TICKER serves the app shell" '[[ $(code deeplink) == 200 ]] && body deeplink | grep -q "<div id=\"root\">"'

fetch report "/api/report/$TICKER"
check "/api/report/$TICKER returns the $TICKER report" '[[ $(code report) == 200 ]] && body report | grep -q "\"kpis\"" && body report | grep -q "\"ticker\":\"$TICKER\""'

fetch members "/api/members?limit=1"
check "/api/members returns a page of members" '[[ $(code members) == 200 ]] && body members | grep -q "\"members\":\["'

fetch missing /api/does-not-exist
check "unknown API route is a JSON 404" '[[ $(code missing) == 404 ]] && body missing | grep -q "\"code\":\"not_found\""'

if ((fail)); then echo "Live smoke test FAILED for $BASE"; else echo "Live smoke test passed for $BASE"; fi
exit $fail
