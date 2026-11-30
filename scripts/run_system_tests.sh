#!/usr/bin/env bash
# System tests against the seeded Compose stack (docker-compose.ci.yml): the real frontend image, a seeded pgvector
# Postgres and a deterministic stand-in for the embedder, LLM and trade-matcher (src/frontend-app/tests/fixtures/).
#   --smoke        start the stack and check one seeded report over HTTP
#   --integration  ...plus the Express integration tests over HTTP (tests/integration/)
#   --all          ...plus the Playwright Chromium system flows (tests/e2e/system.spec.js); the default
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:---all}"
case "$MODE" in --all|--integration|--smoke) ;; *) echo "Usage: $0 [--all|--integration|--smoke]" >&2; exit 2 ;; esac
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (!((major === 22 && minor >= 13) || major >= 24)) { console.error("Use Node 22.13+ (22.x) or Node 24+; CI uses Node 22."); process.exit(1); }'
docker info >/dev/null
PROJECT="ms4-ci-${GITHUB_RUN_ID:-$$}-${GITHUB_RUN_ATTEMPT:-1}"
ARTIFACT_DIR="$ROOT_DIR/.test-artifacts/$PROJECT"
mkdir -p "$ARTIFACT_DIR"
compose() { docker compose --project-name "$PROJECT" --file "$ROOT_DIR/docker-compose.ci.yml" "$@"; }
cleanup() {
  result=$?
  trap - EXIT INT TERM
  compose logs --no-color >"$ARTIFACT_DIR/containers.log" 2>&1 || true
  if ! compose down --volumes --remove-orphans >>"$ARTIFACT_DIR/cleanup.log" 2>&1; then
    echo "Test stack cleanup failed; see $ARTIFACT_DIR/cleanup.log" >&2
    if [ "$result" -eq 0 ]; then result=1; fi
  fi
  echo "System test artifacts: $ARTIFACT_DIR"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose up --build --detach --wait --wait-timeout 180
export TEST_DATABASE_URL="postgresql://ms4:ms4@$(compose port db 5432)/ms4"
export TEST_DOWNSTREAM_URL="http://$(compose port downstream 9001)"
export TEST_BASE_URL="http://$(compose port web 3000)"
node -e 'fetch(process.env.TEST_BASE_URL + "/api/report/AAPL").then(async r => { const body = await r.json(); if (!r.ok || body.data_version !== "ms4-fixture-v1") throw Error("seeded report unavailable"); console.log("Seeded report HTTP smoke passed"); }).catch(e => { console.error(e); process.exit(1); })'

if [ "$MODE" != "--smoke" ]; then
  cd "$ROOT_DIR/src/frontend-app"
  npm ci
  npm run test:integration
  if [ "$MODE" = "--all" ]; then
    # CI installs Chromium (with system deps) before calling this script; locally, install it on first use.
    if [ -z "${CI:-}" ] && [ -z "${PLAYWRIGHT_SKIP_BROWSER_INSTALL:-}" ]; then npx playwright install chromium; fi
    npm run test:e2e:system
  fi
fi
