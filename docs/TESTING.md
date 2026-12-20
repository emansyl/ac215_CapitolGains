# Testing

How CapitolGains is tested, how to run each kind of test locally, and how CI reports it.

## What the tests are for

Each suite exists because of a specific way this app can be wrong:

- A wrong number on a report. Revenue, margins, flags and trade statistics are computed in code, so they are unit- and property-tested, and quality tests check the report rows, chunks and trades the processor produces.
- A confident wrong ticker. A trade attributed to the wrong company is the worst error for a reader. A 45-row hand-labelled golden set holds the matcher above F1 0.90 and checks that bonds, funds and Treasuries never get a confident ticker.
- A weaker model reaching production. The promotion gate compares a candidate with the served model and refuses to promote when it can't read the served model's metrics.
- The LLM saying something it shouldn't. Acceptance tests run a deliberately unsafe fake model and check that advice questions get a disclaimer, injected instructions are ignored and invented citations are removed.
- A deploy that breaks the live site. Every deploy ends with a smoke test against the live URL and rolls back if it fails.

The hermetic unit suites need no SEC access, cloud credentials, a W&B key or downloaded model weights. External services are replaced by fixtures and ML code runs on a tiny randomly initialized Qwen2 model. Separate Docker checks build the real embedding and Ollama images (downloading their models at build time), then exercise CPU inference. None of these checks uses production data or GCP services.

## Bugs these tests found

Writing the property, quality and type checks turned up real defects, now fixed with regression tests:

- An impossible trade date (`02/30/2026`) crashed the whole processor run; a trade dated after its own filing was accepted. Both are now skipped with a warning (`report_data.build_trades`, `trade_problems`).
- The promotion gate treated an unreadable production pointer as "no model yet" and would promote a weaker model; it now fails closed and falls back to the metrics recorded in the pointer.
- `Over $X` amounts were stored as `Over$X` (`report_data.normalize_amount`).
- A House PTR index row with no filing date crashed the House pull (found by mypy; `pull_data.filing_datetime`).
- `normalize_name` was not idempotent ("Class-A", "Foo_Inc"), so training and serving could normalize the same text differently (Hypothesis).
- The answer cache key used a hard-coded model name, so changing the model could serve stale answers; `OLLAMA_MODEL` now feeds both.
- Citation links' accessible names didn't include their visible text (axe, serious).
- Known CVEs in `pypdf` and `pillow` (pip-audit); both upgraded.

## At a glance

| Kind | What it proves here | Where | Count |
| --- | --- | --- | ---: |
| Unit | One function or component in isolation: chunking, 10-K sectioning, YoY flags, manifest hashing, rules matching, prompt and citation building, trade statistics, member-proxy validation, React components and hooks | `src/*/tests` (`-m unit`), `src/frontend-app/tests/*.test.js`, `tests/ui/` | 173 Python, 84 Express, 40 React |
| Property-based | Invariants over generated inputs (Hypothesis, fast-check): chunking keeps every word in order; masking never leaves a ticker; shortlists are <= 5 and deterministic; validators never throw or 500; citations stay in range; pages concatenate to the full list | `-m property`, `tests/properties.test.js`, `tests/test_properties.py` | 54 Python, 9 JS |
| Integration | Parts together: FastAPI app + loader + snapshot, KFP spec + Vertex submitter, preprocess against a transactional fake Postgres and embedder, the containerized Express app against a real seeded pgvector database | `-m integration`, `tests/integration/routes.test.js` | 91 Python, 11 HTTP |
| Quality (data and model) | Produced artifacts are sane (report rows, chunks, trades, manifests); the rule baseline holds F1 >= 0.90 on a 45-row hand-labelled golden set and never gives a bond, fund or Treasury a confident ticker; frozen-metrics regression; the promotion gate; answer citations, computed numbers and prompt order | `-m quality`, `tests/quality.test.js` | 62 Python, 8 JS |
| Contract | Every Express JSON response (including 400/404/409/413/422/429/503 and each SSE event) validates against `openapi.yaml`; every route is documented; the trade-matcher's OpenAPI surface matches a stored snapshot | `tests/contract.test.js`, `test_acceptance.py::*contract*` | 6 + 1 |
| Smoke | The shortest real run of each job: 5-step LoRA training on the tiny model (`configs/smoke.yaml`), the pipeline compiles to six linked steps, `preprocess.main()` end to end, API startup through its real loader, the built image boots and serves; the live site after every deploy | `-m smoke`, `src/frontend-app/scripts/image-smoke.sh`, `src/frontend-app/scripts/live-smoke.sh` | 19 Python, 24 image checks, live checks |
| System | The user's flows in Chromium: against the production `createApp` with fake upstreams, and against the real image + seeded Postgres + HTTP stand-ins; accessibility (axe, WCAG 2.1 AA) and 375/768 px layouts | `e2e/*.spec.mjs`, `tests/e2e/system.spec.js` | 27 + 7 |
| Acceptance | User stories with a promised outcome (below), and answer guardrails; trade-matcher API stories via TestClient | `e2e/acceptance/`, `-m acceptance` | 12 Playwright, 23 Python |
| Real weights (opt-in) | The served fine-tuned model keeps sure-accuracy >= 0.95 and F1 >= 0.80 on the golden set | `-m realweights` with `TM_REAL_MODEL_DIR` | 1 |
| Deploy scripts | The Cloud Run release script and the GKE deploy script, run against fake `gcloud`/`kubectl` that record every call. The GKE test renders the real manifests and checks image tags, Workload Identity, the Cloud SQL proxy target, requests and probes on every container, and that a failed rollout or smoke test rolls all four Deployments back | `src/deployment/tests/` | 2 scripts, 24 GKE checks |
| Static checks | mypy on all five Python services; ESLint; Ruff; pre-commit config validation | `just typecheck`, `just lint` | |
| Dependency audit | No known CVEs in shipped dependencies | `pip-audit` x5, `npm audit --omit=dev` | |

### Acceptance stories

Each is one Playwright file in `src/frontend-app/e2e/acceptance/`, titled Given / When / Then:

1. **Member lookup.** A voter searches the House Members directory and opens a member: every recorded trade is listed, and each filing link is the disclosure's https URL.
2. **Company report.** A user opens NVDA: every KPI value and change and the exact year-over-year flags are shown; the trades tab shows only NVDA trades, matching the API count.
3. **Who sold MSFT.** The computed trade statistics appear before any generated text and match an independent recount; every `[n]`/`[F]` citation opens a real passage; citations the model invented are gone.
4. **Stop and Retry.** Stop keeps the partial answer, marks it incomplete and cancels the model call upstream; Retry replaces it with one complete answer.
5. **Backend down.** Trade service, report database, LLM or network down: a clear message and Try again, never a blank page, and recovery once it is back.
6. **Guardrails.** "Should I buy NVDA?" gets the not-investment-advice note and the model's "you should buy" sentence is removed; an instruction typed into the question, or hidden in a filing passage, is never followed; an off-topic question gets "The sources don't answer this."

The trade-matcher has its own stories in `src/trade-matcher/tests/test_acceptance.py` (a ticker's trades, the member directory and paging, uncertain matches flagged rather than hidden, trade endpoints answering while the model loads, bad input getting a 422 with a clear message).

## Coverage

Gates fail the CI job when line coverage drops below them: **70%** for every Python service (`--cov-fail-under=70`) and the Express server (`.c8rc.json`), **60%** for the React client (`vitest.config.mjs`). Coverage measures service source only; tests, fixtures and configs are excluded. This is executable-line coverage, not the lecture's tests-per-function `coverage(k)`; the latter is not currently measured.

Measured on 2026-12-04 (branch `ms5-k8s`):

| Suite | Tests | Line coverage |
| --- | ---: | ---: |
| data-collector | 39 | 98% |
| data-processor | 86 | 100% |
| trade-matcher | 202 (+1 opt-in) | 92% |
| ml-pipeline | 24 | 99% |
| model-deploy | 11 | 100% |
| frontend-app Express server (`node --test`, c8; unit, contract, property and quality files) | 107 | 97.8% |
| frontend-app React client (Vitest, v8) | 40 | 97.2% |

Python tests per kind (one test can carry two markers in trade-matcher):

| Service | unit | integration | smoke | quality | property | acceptance |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| data-collector | 16 | 4 | 1 | 5 | 11 | 0 |
| data-processor | 40 | 6 | 2 | 20 | 18 | 0 |
| trade-matcher | 98 | 76 | 11 | 35 | 21 | 23 |
| ml-pipeline | 12 | 4 | 4 | 1 | 3 | 0 |
| model-deploy | 7 | 1 | 1 | 1 | 1 | 0 |

### What is not tested

Everything below is either a call to a live outside service or code that only runs on hardware CI doesn't have. Each is exercised another way, listed in the last column.

| Module | Uncovered lines | What they do | Why not in CI / how it is checked instead |
| --- | --- | --- | --- |
| `trade-matcher/trade_matcher/extract.py` (72%) | 198-262, 354-360 | Tesseract OCR for scanned PTRs: orientation search, grid removal, word extraction | Needs the Tesseract binary and real scans. Checked by the MS3 OCR run (94 of 122 scans read, 9,304 rows; `docs/ms3/`) and the extract step of every Vertex pipeline run |
| `trade-matcher/trade_matcher/model.py` (86%) | 25-29, 66-71, 93-94 | CUDA/MPS device choice, downloading the real Qwen2.5-0.5B, merging the LoRA adapter | Tests use a tiny random-weight model on CPU. The real path runs in Vertex training and in the opt-in `realweights` test |
| `trade-matcher/cli.py` (90%) | 28-30, 110-126, 202-204 | Process-pool OCR worker, the `train` command's GCS data download, `serve` (starts uvicorn) | `train` runs in every pipeline run; `serve` is the API container's command, checked by `smoke_test.sh` against the deployed API |
| `trade-matcher/trade_matcher/train.py` (93%) | 237-240, 277-278 | W&B logging of the baseline row, GPU-only branches | W&B is off in tests; visible in the W&B project for each Vertex run |
| `trade-matcher/trade_matcher/api.py` (98%) | 136-138 | Catch-all 500 handler for an exception no route expected | No route raises one on purpose |
| `data-collector/pull_data.py`, `pull_ptr_corpus.py`, `check_new_ptrs.py` | 1-2 lines each | The `__main__` entry lines | Each `main()` is tested directly |
| `frontend-app/server/runtime.cjs` (90%) | 37-42 | Fetching a Google identity token from the metadata server (`USE_GCP_AUTH=1`) | Only exists on Cloud Run; the live smoke test after every deploy goes through it |
| `frontend-app/server.js` (88%) | 54-60 | `listen` and the `SIGTERM` handler when run as a program | The image smoke test starts the server with `node server.js`. The SIGTERM path runs on every rollout (Cloud Run and GKE stop old pods with SIGTERM) but no test asserts it |

The seeded frontend stack still uses a constant-vector embedder for deterministic failure scenarios. A separate real-data Docker check verifies three labeled query/passage rankings with the actual BGE model, then verifies retrieval through the frontend against processor-generated pgvector rows. This is a small retrieval regression set, not a comprehensive RAG quality benchmark. Trade-matcher model quality is checked separately by the opt-in `realweights` test and the promotion gate on every pipeline run.

The `llm` image contains third-party Ollama and Gemma weights, not application functions to unit-test. Its custom caller and streaming parser are unit-tested in the frontend suite. CI additionally builds and starts the real image and runs `bash src/llm/image-smoke.sh IMAGE`: model inventory plus a real, short CPU inference. This is a container smoke/integration test, not a unit test of Ollama internals or a language-model quality benchmark. PostgreSQL and the Cloud SQL proxy are also third-party images. If "unit tests in every container" is interpreted literally for these third-party components, confirm this scope with the TF.

Factual trade lookups (who/which members/how many/how much) return the existing computed `trade_summary` with `[F]`, bypassing generation and the old answer cache. JSON and streaming responses use the same path, and the stream sends context before answer text. Explanation and investment-advice questions retain the guarded generation path. Regression tests cover the observed wrong-name/share-count answer, cached answers, the HTTP integration response, and browser citation links.

## Run the tests locally

Requirements: Python 3.12+ with [`uv`](https://docs.astral.sh/uv/), Node.js 22.13+ (22.x) with npm, Docker with Compose for the system tests, and optionally [`just`](https://just.systems) (`brew install just`, or prefix any recipe with `uvx --from rust-just`).

One command per kind (`just` lists them all):

```bash
just setup              # uv sync every Python service, npm ci the frontend
just lint               # every pre-commit hook on every file + ESLint
just typecheck          # mypy on each Python service
just test-unit          # pytest -m unit everywhere + Express + React
just test-property      # Hypothesis
just test-integration   # pytest -m integration everywhere
just test-quality       # data/model quality, golden set, promotion gate
just test-smoke         # smoke tests + the built-image smoke check (needs Docker)
just test-acceptance    # trade-matcher stories + Playwright user stories
just test-system        # seeded stack: integration over HTTP + Playwright (needs Docker)
just coverage           # every suite with the 70% gate
just check              # lint + typecheck + all hermetic tests
just live-smoke         # read-only checks against the deployed app
```

Without `just`, the same commands by hand:

```bash
# one Python service, all tests with the gate, or one kind
cd src/trade-matcher && uv sync --frozen --all-extras
uv run --frozen pytest -q --cov=. --cov-fail-under=70 --cov-report=term-missing
uv run --frozen pytest -m smoke          # or unit, integration, quality, property, acceptance
uv run --frozen mypy
TM_REAL_MODEL_DIR=../../outputs/trade-matcher/rag-v1 uv run --frozen pytest -m realweights   # opt-in

# frontend (from src/frontend-app, after npm ci)
npm run lint
npm run test:coverage          # Express server under c8 (70% gate)
npm run test:ui:coverage       # React client under v8 (60% gate)
npm run test:contract          # responses vs openapi.yaml
npm run build
npx playwright install chromium   # once
npm run test:e2e:flows         # system flows, axe, responsive
npm run test:acceptance        # user stories + guardrails
npm run smoke:live -- https://frontend-app-64dmk7w5la-uc.a.run.app

# seeded stack (from the repo root)
scripts/run_system_tests.sh --smoke | --integration | --all

# Actual BGE embedder, processor, pgvector and frontend (Docker + uv; no Node install needed)
bash scripts/run_data_tests.sh
```

Each seeded-stack run creates its own Compose project (`ms4-ci-<pid>`) on random loopback ports and removes everything on exit; container logs land in `.test-artifacts/<project>/containers.log`. The stack ([`docker-compose.ci.yml`](../docker-compose.ci.yml)) is the real `frontend-app` image, `pgvector/pgvector:0.8.0-pg17` loaded from [`tests/fixtures/seed.sql`](../src/frontend-app/tests/fixtures/seed.sql), and [`tests/fixtures/downstream.js`](../src/frontend-app/tests/fixtures/downstream.js), which answers as the embedder, Ollama and the trade-matcher; `POST /__control` switches its failure modes for the outage tests.

The real-data checks use [`docker-compose.data-tests.yml`](../docker-compose.data-tests.yml) with a fresh database, synthetic XBRL/10-K/PTR fixtures, and real CPU embeddings. They check 384-dimensional finite vectors, labeled top-1 retrieval, report numbers and source links, chunk metadata and the HNSW index, frontend report/search responses, unchanged chunks on rerun, and transaction rollback after a failed refresh. The embedder runs with `HF_HUB_OFFLINE=1` so runtime downloads cannot hide missing baked model files. Random loopback ports and a unique `data-ci-*` Compose project isolate each run; containers and volumes are removed on exit. JUnit, JSON reports, fixture inputs and processor/container logs are saved under `.test-artifacts/data-ci-*/` and uploaded as `real-data-integration` in CI, including on failure. Build/startup failures may only have logs. Initial image builds require internet access and take longer than cached reruns; no training, Ollama, live SEC requests or cloud credentials are involved.

## Pre-commit

`uvx pre-commit install` (or `just hooks`) runs these on every commit, and CI runs them on every file: trailing whitespace, end of file, LF line endings, merge-conflict markers, YAML/JSON/TOML syntax, files over 2 MB, private keys, executables without a shebang, committed `.env` files, Ruff lint + format, `validate-pyproject`, and `uv lock --check` for every service (the lockfile must match `pyproject.toml`). Test-only packages live in each service's `[dependency-groups]` (`test`, `dev`), so `uv sync --no-dev` in the Dockerfiles keeps them out of production images.

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push to `milestone4`, `milestone5` and `test/**`, every pull request to `main` or `milestone4`, on demand, and from `deploy.yml` before every deploy. Other feature branches get CI once a pull request is opened.

| Job | Runs | Reports |
| --- | --- | --- |
| `pre-commit (ruff)` | every hook above on every file | job log |
| `pytest (<service>)` x 5 | `pytest --cov-fail-under=70 --junitxml` | coverage % and test counts per kind in the run summary; `coverage-<service>` artifact (XML, HTML, JUnit) |
| `mypy (<service>)` x 5 | `uv run mypy` | job log |
| `dependency audit` | `pip-audit` on each service's production deps, `npm audit --omit=dev --audit-level=high` | job log |
| `node --test (frontend-app)` | ESLint; Express tests (unit, contract, property, quality) under c8; React tests under v8; `vite build` | server and client coverage % in the run summary; `coverage-frontend-app` artifact includes both HTML coverage reports |
| `playwright (frontend-app)` | system flows + axe + responsive, then the acceptance stories | acceptance pass count in the run summary; `playwright-report` artifact (HTML, JUnit, traces) |
| Password portal checks | Node tests cover the auth boundary, cookie expiry/rotation, Origin checks and rate limits; `npm run test:auth` exercises browser login/session/logout and accessibility | included in Express coverage and `playwright-report/auth`, plus `test-results/auth.xml` |
| `deploy script checks` | bash syntax, fake-`gcloud` deploy script tests | job log |
| `docker compose build` | builds four images, then runs real embedding/retrieval and processor-to-PostgreSQL/frontend checks; the large trade-matcher image is built on deploy, with its Python code unit-tested here | `real-data-integration` artifact: JUnit, JSON results, fixture inputs, processor/container logs |
| `llm image smoke test` | builds the actual CPU Ollama/Gemma image, verifies the baked model and performs a bounded 16-token inference | job log |
| `frontend image smoke test` | `image-smoke.sh`: boot, routes, deep links, security headers, `/api/health`, OpenAPI | job log |
| `seeded stack system tests` | `scripts/run_system_tests.sh --all` | `system-tests` artifact (Playwright HTML + JUnit, traces, container logs) |
| `MS4 CI complete` | fails unless every job above succeeded | the one check name for branch protection |

[`deploy.yml`](../.github/workflows/deploy.yml) (every merge to `main`) runs all of the above, builds and deploys to Cloud Run, then runs `src/frontend-app/scripts/live-smoke.sh` against the live URL; if the smoke test fails, frontend traffic is routed back to the revision that was serving before the deploy.

## Troubleshooting

- **Docker is unavailable.** Start Docker Desktop and confirm `docker info` works; `run_system_tests.sh` exits before starting anything otherwise.
- **Chromium is missing.** `cd src/frontend-app && npx playwright install chromium` (on Linux add `--with-deps`).
- **Node version.** The scripts refuse Node 23 and anything below 22.13. `src/frontend-app/.nvmrc` says 22.
- **Rate limit in local testing.** The Ask routes allow `ASK_RATE_LIMIT` questions per minute per client (default 10); set `ASK_RATE_LIMIT=0` to turn it off locally. The seeded stack sets 1000.
- **Stale stack.** If a run was killed, `docker compose -p <project> -f docker-compose.ci.yml down -v` removes it.
