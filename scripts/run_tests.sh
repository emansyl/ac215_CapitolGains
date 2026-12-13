#!/usr/bin/env bash
# Run the unit suites (--unit, the default), or everything including the seeded-stack system and browser tests (--all).
# Same commands as CI (.github/workflows/ci.yml); see docs/TESTING.md.
set -euo pipefail

mode="${1:---unit}"
if [ "$#" -gt 1 ] || { [ "$mode" != "--unit" ] && [ "$mode" != "--all" ]; }; then
  echo "Usage: $0 [--unit|--all]" >&2
  exit 2
fi

if ! command -v uv >/dev/null; then
  echo "Install uv to run the Python tests." >&2
  exit 1
fi

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "Install Node.js 22.13+ (22.x) or Node.js 24+ with npm to run the frontend tests." >&2
  exit 1
fi
node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (!((major === 22 && minor >= 13) || major >= 24)) {
    console.error("Use Node.js 22.13+ (22.x) or Node.js 24+ to run the frontend tests.");
    process.exit(1);
  }
'

if [ "$mode" = "--all" ]; then
  if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
    echo "Install and start Docker with Docker Compose to run the system and browser tests." >&2
    exit 1
  fi
fi

root_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root_dir/src"
for service in data-collector data-processor trade-matcher ml-pipeline model-deploy; do
  echo "== $service"
  (
    cd "$service"
    uv sync --frozen --all-extras
    uv run --frozen pytest -q --cov=. --cov-fail-under=70 \
      --cov-report=term-missing --cov-report=xml --cov-report=html --junitxml=test-results.xml
  )
done

echo "== frontend-app"
(
  cd frontend-app
  npm ci
  npm run lint           # ESLint: server, client (JSX), tests, e2e
  npm run test:coverage  # Express server tests under c8, 70% line gate
  npm run test:ui:coverage   # Vitest + Testing Library component tests (60% client gate)
)

if [ "$mode" = "--all" ]; then
  "$root_dir/scripts/run_system_tests.sh" --all
fi
