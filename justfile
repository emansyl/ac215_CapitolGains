# One stable command per check (Lecture 9: "just test, just lint, just fmt"). Install just with
# `brew install just`, or run any recipe without installing: `uvx --from rust-just just <recipe>`.
# `just` alone lists the recipes.

set shell := ["bash", "-euo", "pipefail", "-c"]

python_services := "data-collector data-processor trade-matcher ml-pipeline model-deploy"
frontend := "src/frontend-app"

default:
    @just --list --unsorted

# --- setup -------------------------------------------------------------------------------------------------

# Install every Python service's locked deps and the frontend's npm deps.
setup:
    for s in {{python_services}}; do (cd src/$s && uv sync --frozen --all-extras); done
    cd {{frontend}} && npm ci

# Install the git pre-commit hook (runs `just check`'s fast half on every commit).
hooks:
    uvx pre-commit install

# --- code quality ------------------------------------------------------------------------------------------

# Auto-format Python (ruff) in place.
fmt:
    uvx ruff format src
    uvx ruff check --fix src

# Every pre-commit hook on every file: whitespace, YAML/JSON/TOML, private keys, .env, ruff, pyproject, uv.lock.
lint:
    uvx pre-commit run --all-files --show-diff-on-failure
    cd {{frontend}} && npm run lint

# Static type checks: mypy on each Python service.
typecheck:
    for s in {{python_services}}; do echo "== mypy $s"; (cd src/$s && uv run --frozen mypy); done

# --- tests, by the Lecture 13 taxonomy ---------------------------------------------------------------------

# Run pytest with a marker expression in every Python service (e.g. `just pytest-marker "smoke"`).
pytest-marker expr:
    for s in {{python_services}}; do echo "== $s: -m '{{expr}}'"; (cd src/$s && uv run --frozen pytest -q -m "{{expr}}" -p no:cacheprovider) || [ $? -eq 5 ]; done

# Unit tests: one function or component in isolation (Python + Express + React).
test-unit:
    just pytest-marker "unit"
    cd {{frontend}} && npm run test:server && npm run test:ui

# Property-based tests (Hypothesis in Python, fast-check in JS): invariants over generated inputs.
test-property:
    just pytest-marker "property"

# Integration tests: several parts together (HTTP app + fake upstreams, tiny random-weight model).
test-integration:
    just pytest-marker "integration"

# Data and model quality: artifact sanity checks, golden-set thresholds, promotion gate.
test-quality:
    just pytest-marker "quality"

# Smoke tests: the shortest real run of each job (5-step training, pipeline compile, app boot, image boot).
test-smoke:
    just pytest-marker "smoke"
    src/frontend-app/scripts/image-smoke.sh "$(docker build -q src/frontend-app)" 3000

# Acceptance tests: user stories + guardrails, end to end in a browser and against the trade-matcher API.
test-acceptance:
    just pytest-marker "acceptance"
    cd {{frontend}} && npm run build && npm run test:acceptance

# System tests: the real frontend image + seeded Postgres + fake upstreams, driven over HTTP and in Chromium.
test-system:
    bash scripts/run_system_tests.sh --all

# Every Python suite with its coverage gate, plus the Express server under c8.
coverage gate="70":
    for s in {{python_services}}; do echo "== $s"; (cd src/$s && uv run --frozen pytest -q --cov=. --cov-report=term-missing:skip-covered --cov-fail-under={{gate}}); done
    cd {{frontend}} && npm run test:coverage

# Everything CI runs that needs no Docker.
test:
    just coverage
    cd {{frontend}} && npm run test:ui && npm run build && npm run test:e2e

# The pre-push checklist: lint, types, all hermetic tests.
check: lint typecheck test

# --- deployed app ------------------------------------------------------------------------------------------

# Smoke-test a deployed frontend (default: the live Cloud Run URL). Read-only; tolerates cold starts.
live-smoke url="https://frontend-app-64dmk7w5la-uc.a.run.app":
    bash {{frontend}}/scripts/live-smoke.sh {{url}}
