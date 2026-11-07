#!/usr/bin/env bash
# Run every service's tests. Python via uv; Node in a throwaway container if Node isn't installed.
set -euo pipefail
cd "$(dirname "$0")/../src"
for service in data-collector data-processor trade-matcher ml-pipeline; do
  echo "== $service" && (cd "$service" && uv sync -q --all-extras && uv run pytest -q --cov=. --cov-report=term-missing)
done
echo "== frontend-app"
if command -v npm >/dev/null; then
  (cd frontend-app && npm install --silent && npm test)
else
  docker run --rm -v "$PWD/frontend-app":/src:ro node:22-slim sh -c "cp -r /src /app && cd /app && rm -rf node_modules && npm ci --silent && npm test"
fi
