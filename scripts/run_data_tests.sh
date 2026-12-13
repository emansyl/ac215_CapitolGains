#!/usr/bin/env bash
# Real embedder + processor + PostgreSQL + frontend; no GCP credentials, production data or LLM needed.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"
docker info >/dev/null
export DATA_TEST_PROJECT="data-ci-${GITHUB_RUN_ID:-$$}-${GITHUB_RUN_ATTEMPT:-1}"
export DATA_TEST_ARTIFACTS="$ROOT_DIR/.test-artifacts/$DATA_TEST_PROJECT"
export DATA_TEST_RAW="$DATA_TEST_ARTIFACTS/raw"
mkdir -p "$DATA_TEST_RAW"
compose() { docker compose --project-name "$DATA_TEST_PROJECT" --file "$ROOT_DIR/docker-compose.data-tests.yml" "$@"; }
cleanup() {
  result=$?
  trap - EXIT INT TERM
  compose logs --no-color >"$DATA_TEST_ARTIFACTS/containers.log" 2>&1 || true
  if ! compose down --volumes --remove-orphans >>"$DATA_TEST_ARTIFACTS/cleanup.log" 2>&1; then
    echo "Test stack cleanup failed" >&2
    if [ "$result" -eq 0 ]; then result=1; fi
  fi
  echo "Data integration artifacts: $DATA_TEST_ARTIFACTS"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose build embedder processor web 2>&1 | tee "$DATA_TEST_ARTIFACTS/build.log"
compose up --detach --wait --wait-timeout 180 db embedder web 2>&1 | tee "$DATA_TEST_ARTIFACTS/startup.log"
export DATA_TEST_DATABASE_URL="postgresql://ci:ci@$(compose port db 5432)/ci"
export DATA_TEST_EMBEDDER_URL="http://$(compose port embedder 8000)"
export DATA_TEST_WEB_URL="http://$(compose port web 3000)"
uv run --project src/data-processor --frozen pytest -q \
  -c src/data-processor/pyproject.toml scripts/integration/test_data_stack.py \
  --junitxml="$DATA_TEST_ARTIFACTS/results.xml" 2>&1 | tee "$DATA_TEST_ARTIFACTS/pytest.log"
