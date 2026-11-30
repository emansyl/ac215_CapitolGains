# Testing

How CapitolGains is tested, how to run each layer locally, and how CI reports it. Milestone 4 deliverable 5 (test documentation); the coverage gate is deliverable 4.

## Tools

| Layer | Tool | Where |
| --- | --- | --- |
| Python unit + integration tests, coverage | [pytest](https://docs.pytest.org) + pytest-cov, run with `uv` | `src/<service>/tests/` for data-collector, data-processor, trade-matcher, ml-pipeline, model-deploy |
| Python lint + format | [Ruff](https://docs.astral.sh/ruff/) via pre-commit (also trailing whitespace, YAML, large files) | `ruff.toml`, `.pre-commit-config.yaml` |
| Express server tests, coverage | Node's built-in `node --test` + [c8](https://github.com/bcoe/c8) | `src/frontend-app/tests/*.test.js`, `.c8rc.json` |
| React component tests | [Vitest](https://vitest.dev) + Testing Library (jsdom) | `src/frontend-app/tests/ui/` |
| JavaScript lint | [ESLint](https://eslint.org) (correctness rules only; server, client JSX, tests, e2e) | `src/frontend-app/eslint.config.cjs` |
| Browser flows against fixtures | [Playwright](https://playwright.dev) (Chromium) against `e2e/fixture-server.cjs` | `src/frontend-app/e2e/*.spec.mjs`, `playwright.config.mjs` |
| System tests against the real stack | Docker Compose + `node --test` over HTTP + Playwright | `docker-compose.ci.yml`, `src/frontend-app/tests/integration/`, `tests/e2e/system.spec.js`, `playwright.system.config.cjs` |
| Deploy scripts | bash syntax check + a fake `gcloud` that records every call | `src/deployment/tests/test_selective_deploy.sh` |
| Image smoke test | `curl` against the built frontend image, no database or model | `src/frontend-app/scripts/image-smoke.sh` |

## What each layer covers

| Layer | Tests | What it proves |
| --- | ---: | --- |
| **Unit (Python)** data-collector, data-processor, trade-matcher, ml-pipeline, model-deploy | see table below | Manifest and snapshot hashing, SEC HTML cleaning, 10-K sectioning and chunking, report numbers and flags from XBRL, PTR extraction (including OCR rows), the rule baseline and model matching, dataset splits, the trade-matcher FastAPI validation and error paths (422/503), the KFP pipeline spec, the embedding API without loading weights |
| **Unit (Express server)** `tests/*.test.js` | 73 | Question cleaning, prompt building and citation numbering, ticker detection, per-company result merging, trade statistics and summaries, the streaming chat handlers (SSE framing, cancellation, cache), the member proxy (parameter validation, upstream error mapping), app wiring with isolated instances |
| **Unit (React)** `tests/ui/` | 27 | Member directory, member detail, company page, Ask panel: loading, error, empty and conflict states, URL-backed filters and paging, streaming answer rendering, Stop/Retry |
| **Integration (HTTP, real Postgres)** `tests/integration/routes.test.js` | 11 | The containerized app against a seeded pgvector database and a deterministic stand-in for the embedder, LLM and trade-matcher: report lookup, filtered retrieval, Ask with the answer cache, the SSE stream, trade statistics by question type, member routes, and every fallback (trade-matcher down, LLM down, embedder down, database error, bad input) |
| **System (browser, fixture server)** `e2e/*.spec.mjs` | 14 | User flows in Chromium through the production `createApp` with fake upstreams: members → trades → company → Back, deep links, paging and snapshot rotation, streamed answers, Stop/Retry, interruption, hostile input, 375 px layout |
| **System (browser, seeded stack)** `tests/e2e/system.spec.js` | 7 | The same UI against the real image, real Postgres and the HTTP fixture: directory, member → ticker → report with seeded numbers, streamed Ask with computed trade facts, LLM/retrieval/trade-service outages, report-less ticker, 404 page |
| **Smoke** `image-smoke.sh` | 19 checks | The built image starts, serves the app shell and deep links, caches assets immutably, keeps API 404s JSON, rejects bad input, ships no source maps or Vite |

## Coverage gate

Every pytest run uses `--cov-fail-under=50`, and the Express server tests run under c8 with `"lines": 50` in `.c8rc.json`, so a drop below 50% line coverage fails the job. The gate applies to API and backend code (the MS4 threshold); the React client and training notebooks are tested but not gated. Coverage measures service source only: `tests/`, fixtures, `e2e/`, `client/` and configs are excluded.

Measured on this branch (local run, 2026-11-30):

| Suite | Tests | Line coverage |
| --- | ---: | ---: |
| data-collector | 15 | 99% |
| data-processor | 15 | 64% |
| trade-matcher | 119 | 87% |
| ml-pipeline | 5 | 56% |
| model-deploy | 9 | 100% |
| frontend-app (Express server, c8) | 73 | 96.9% |

Known gaps: `server.js` lines 34-40 (the `SIGTERM` shutdown path), `runtime.cjs` file logging, and the legacy `reports.cjs` log branches. Model quality is not a coverage question: the trade-matcher's F1 and uncertainty metrics are evaluated with real weights in [`docs/ms3/README.md`](ms3/README.md).

## Run the tests locally

Requirements: Python 3.12+ with [`uv`](https://docs.astral.sh/uv/), Node.js 22.13+ (22.x) or 24+ with npm, and Docker with Compose for the system tests. The tests use fixtures only: no SEC contact, cloud credentials, model weights or W&B key.

Everything that CI runs without Docker (five pytest suites with the gate, ESLint, server tests under c8, Vitest):

```bash
scripts/run_tests.sh
```

Add the seeded-stack system tests (Compose + integration over HTTP + Playwright):

```bash
scripts/run_tests.sh --all
```

One Python service:

```bash
cd src/trade-matcher && uv sync --frozen --all-extras
uv run --frozen pytest -q --cov=. --cov-fail-under=50 --cov-report=term-missing
```

Frontend, by layer (from `src/frontend-app`, after `npm ci`):

```bash
npm run lint              # ESLint
npm run test:coverage     # Express server tests under c8 (50% gate); npm run test:server for the tests alone
npm run test:ui           # Vitest + Testing Library
npm run build && npm run test:e2e   # Playwright against e2e/fixture-server.cjs (npx playwright install chromium once)
```

The seeded stack on its own:

```bash
scripts/run_system_tests.sh --smoke         # start the stack, check one seeded report over HTTP
scripts/run_system_tests.sh --integration   # ...plus tests/integration/routes.test.js
scripts/run_system_tests.sh --all           # ...plus tests/e2e/system.spec.js in Chromium (default)
```

Each run creates its own Compose project (`ms4-ci-<pid>`), binds the containers to random loopback ports, keeps the fixture database in memory, and removes everything on exit. Container logs land in `.test-artifacts/<project>/containers.log`.

The seeded stack ([`docker-compose.ci.yml`](../docker-compose.ci.yml)) is three containers: the real `frontend-app` image, `pgvector/pgvector:0.8.0-pg17` loaded from [`tests/fixtures/seed.sql`](../src/frontend-app/tests/fixtures/seed.sql) (three fictional companies, one 10-K chunk each, `data_version` `ms4-fixture-v1`), and [`tests/fixtures/downstream.js`](../src/frontend-app/tests/fixtures/downstream.js), which answers as the embedder (`/embed`), Ollama (`/api/chat`, streamed NDJSON) and the trade-matcher (`/trades/:ticker`, `/members`, `/members/:id/trades`) with four fictional House members. `POST /__control` switches its failure modes, which is how the outage tests work.

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push to `milestone4` and `test/**`, on every pull request to `main` or `milestone4`, and on demand. [`deploy.yml`](../.github/workflows/deploy.yml) calls the same workflow before deploying from `main`.

| Job | Runs | Reports |
| --- | --- | --- |
| `pre-commit (ruff)` | Ruff lint + format, whitespace, YAML | job log |
| `pytest (<service>)` × 5 | `uv run pytest --cov-fail-under=50 --junitxml` | coverage % in the run summary; `coverage-<service>` artifact: `coverage.xml`, `htmlcov/`, JUnit |
| `node --test (frontend-app)` | ESLint, server tests under c8, Vitest, `vite build` | coverage % in the run summary; `coverage-frontend-app` artifact |
| `playwright (frontend-app)` | 14 fixture-server flows in Chromium | `playwright-report` artifact on failure |
| `deploy script checks` | bash syntax, fake-gcloud deploy script tests | job log |
| `docker compose build` | builds the four non-model images | job log |
| `frontend image smoke test` | `image-smoke.sh` against the built image | job log |
| `seeded stack system tests` | `scripts/run_system_tests.sh --all` | `ms4-system-tests` artifact: Playwright HTML + JUnit, traces, container logs |
| `MS4 CI complete` | fails unless every job above succeeded | the one check name for branch protection |

Making `MS4 CI complete` a required check on `milestone4` and `main` is a repository setting; the workflow cannot set it.

## Troubleshooting

- **Docker is unavailable.** Start Docker Desktop and confirm `docker info` works; `run_system_tests.sh` exits before starting anything otherwise.
- **Chromium is missing.** `cd src/frontend-app && npx playwright install chromium` (on Linux add `--with-deps`).
- **Node version.** The scripts refuse Node 23 and anything below 22.13. `src/frontend-app/.nvmrc` says 22.
- **Stale stack.** If a run was killed, `docker compose -p <project> -f docker-compose.ci.yml down -v` removes it; the project name is printed as "System test artifacts: .test-artifacts/<project>".
