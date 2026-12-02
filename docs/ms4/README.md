# Milestone 4: design and development

MS4 turns the pipeline (MS2) and the trade-matcher model (MS3) into a user-facing application with CI and an automated test suite. The deliverables are mapped in the [top-level README](../../README.md#milestone-4-deliverables). This page lists what changed since MS3 and where the evidence is.

- Design document: [`DESIGN.md`](DESIGN.md)
- Testing: [`../TESTING.md`](../TESTING.md)
- Evidence: [`evidence/`](evidence) (live deployment) and [`../evidence/frontend-react/`](../evidence/frontend-react) (fixture-backed captures of every UI state, streaming walkthrough video, SSE timing trace)

## Changes since Milestone 3

**Frontend (`src/frontend-app`)**

- The static report page (`public/`) is replaced by a React 19 + Vite client (`client/`) served by the same Express container. House Members is the landing page; Companies is the second view. Filters and paging are URL-backed, so Back restores them.
- Per-member pages: `/members` lists every member found in the loaded PTR predictions; `/members/:id` shows that member's recorded trades with ticker and buy/sell filters, uncertainty and scanned-form markers, and a link to the filing.
- Streaming answers: `POST /api/ask/stream` sends the retrieved passages and computed facts first, then the answer as Gemma writes it (server-sent events). Stop cancels the model call; leaving the page aborts it; only complete answers are cached. `POST /api/ask` (JSON) still works.
- Every load has an explicit loading, error (with Try again) and empty state. A changed prediction snapshot resets paging with a notice instead of showing a mixed page.
- The Express server is split into modules under `server/` (app wiring, report service, chat, Ollama stream reader, member proxy, answer cache, upstream helpers). Unknown `/api/*` routes and missing assets return JSON 404s. The image is two-stage: Vite build, then a production-only runtime.

**trade-matcher API (`src/trade-matcher`)**

- New `GET /members` and `GET /members/{id}/trades` over a content-hashed snapshot of the predictions (`snapshot_version`), with 409 when the snapshot changes under a paging client. `GET /trades/{ticker}` gained paging fields. All three keep working while the model is still loading.

**CI and tests**

- CI runs on every push to `milestone4` (and `test/**`) as well as on pull requests to `main`.
- Coverage gate: every pytest suite runs with `--cov-fail-under=50`; the Express server tests run under c8 with the same 50% line gate. Coverage percentages are written to the run summary and uploaded as artifacts.
- model-deploy (the embedding API) got its first tests through an app factory that loads no model weights; data-collector's tests grew from 9 to 15 (manifest, refresh and failure paths).
- ESLint covers the server, the React client and the tests.
- System tests: `docker-compose.ci.yml` starts the real frontend image, a seeded pgvector Postgres and a deterministic stand-in for the embedder, Ollama and the trade-matcher. 11 integration tests exercise the API over HTTP and 7 Playwright flows drive the React UI, including every outage state. Main's 14 fixture-server Playwright flows and the image smoke test still run too.
- One `MS4 CI complete` check gates on every job.

**Deployment (`src/deployment`)**

- Every `gcloud` call names the project explicitly; `7_deploy_frontend_upgrade.sh` adds inventory, release and rollback for the frontend upgrade; deploy scripts have their own tests with a fake `gcloud`.

**Testing and quality pass (after the MS4 submission, 2026-12-02)**

- Every kind of test from Lecture 13 now exists and runs in CI, each selectable on its own (pytest markers, Playwright projects, `just` recipes): unit, integration, system, smoke, acceptance, plus Hypothesis/fast-check property tests, data and model quality checks, OpenAPI contract tests, axe accessibility and 375/768 px layout checks. See [`../TESTING.md`](../TESTING.md).
- Coverage gates raised to 70% on every Python service (now 92-100%), React client gated at 60% (97%). mypy on all five services; `pip-audit` and `npm audit` in CI; pre-commit validates configs, lockfiles and blocks secrets.
- Answer guardrails (`server/guardrails.cjs`): instructions hidden in questions or filings are neutralized; invented citations and "you should buy" sentences are removed; advice questions get a not-investment-advice note. Ask is rate-limited per client.
- `GET /api/health` (upstream reachability), `GET /api/openapi.json`, security headers (CSP, nosniff, frame and referrer policies), one shared ticker list, one model-name source for generation and the answer cache, typed errors on every route.
- Deploys run `live-smoke.sh` against the live URL and roll the frontend back automatically if it fails. The promotion gate now fails closed.
- Bugs found by the new tests are listed in [`../TESTING.md`](../TESTING.md#bugs-these-tests-found).

## Not in MS4

Kubernetes deployment, scaling, deploy-on-merge to the cluster and automated retraining triggers are Milestone 5 (the 70% coverage target is already met). The cloud deployment still runs on Cloud Run as in MS2/MS3.
