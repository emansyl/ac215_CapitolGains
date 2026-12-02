# MS4 TF presentation: run sheet

The [official MS4 page](https://harvard-iacs.github.io/2026-AC215/milestone4/) grades a **15-minute team presentation with slides** at the regular TF meeting, then Q&A on the slides *and* the repository (code, configs, CI, tests, design choices), asked of the team and of individual members. "I didn't do that part" is not an acceptable answer, so everyone should be able to open every file below and say what it does.

Submission: the `milestone4` branch, commit hash on Canvas by **10:00 PM ET, Monday 2026-12-01**.

## Before the meeting (10 minutes)

- [ ] Warm the deployed app: open https://frontend-app-64dmk7w5la-uc.a.run.app, click a member, open `/companies/MSFT`, ask one question. Cloud Run scales to zero; the first Ask after a cold start can take 1-2 minutes while Gemma loads. Also hit https://trade-matcher-api-64dmk7w5la-uc.a.run.app/health until `"backend":"finetuned"`.
- [ ] Have the local stack running as a backup (`docker compose up --build`, 5-15 min on first run): http://localhost:3000 and http://localhost:8080/docs.
- [ ] Open tabs: the GitHub Actions run for the `milestone4` branch (green `MS4 CI complete`, coverage lines in the run summary), `docs/ms4/DESIGN.md` rendered on GitHub (Mermaid diagrams), `docs/TESTING.md`.
- [ ] Clone of `milestone4` open in an editor for the "open this file" questions.

## 15-minute outline

| Min | Slide | Say | Open if asked |
| --- | --- | --- | --- |
| 0-1 | Recap | CapitolGains: a sourced one-page view of a company and of House members' trades, from SEC filings and House disclosures. MS2 built the RAG pipeline for 5 tickers, MS3 trained the trade-matcher that maps every PTR row to a ticker. MS4 is the application around them. | `README.md` (MS4 table) |
| 1-3 | Design: architecture | Seven containers locally, one command. Browser → React client → Express API → embedder, pgvector, trade-matcher API, Ollama. Cloud: same images on Cloud Run + Cloud SQL. Show the solution-architecture diagram. | `docs/ms4/DESIGN.md` §2-3, `docker-compose.yml` |
| 3-5 | Design: data flow + sequence | Ingestion (SEC EDGAR, House PTRs) → preprocessing (chunks, XBRL numbers, OCR) → models (bge-small, trade-matcher, Gemma) → API → UI. Walk the `POST /api/ask/stream` sequence: passages and computed facts go to the browser *before* any generated text; Stop cancels the model call. Numbers come from code, the model only writes prose. | `DESIGN.md` §4-5, `src/frontend-app/server/chat.cjs`, `server/reports.cjs` |
| 5-8 | Frontend demo (live) | House Members → a member's trades (filters, "(?)" uncertainty, scanned-form marker, filing link) → click a ticker → company report (KPIs, flags, trends) → Ask "Who in Congress sold Microsoft stock?" → trade stats computed in code, then the streamed cited answer; press Stop, then Retry. Point out loading, empty and error states. | `src/frontend-app/client/App.jsx`, `features/members/MemberDetail.jsx`, `features/ask/AskPanel.jsx` |
| 8-9 | API contract | Express routes table; trade-matcher OpenAPI at `/docs`. Typed JSON errors (`code`, `retryable`), 409 on a changed prediction snapshot, 503 while the model loads. | `DESIGN.md` §6, `docs/ms3/API.md`, `src/trade-matcher/trade_matcher/api.py` |
| 9-11 | CI | Every push to `milestone4` and every PR: pre-commit (Ruff, YAML/JSON/TOML, private keys, `.env`, `uv lock --check`), mypy x5, `pip-audit` + `npm audit`, five pytest suites at `--cov-fail-under=70`, Express + React suites with coverage, OpenAPI contract tests, Playwright system + axe + responsive + acceptance, `docker compose build`, image smoke, seeded-stack system tests, one `MS4 CI complete` check. Show a green run and the summary: coverage per service and test counts per kind. Deploys end with `live-smoke.sh` and automatic rollback. | `.github/workflows/ci.yml`, `deploy.yml`, `.pre-commit-config.yaml` |
| 11-13 | Tests | The Lecture 13 taxonomy, every kind selectable (`just test-unit`, `just test-smoke`, `just test-acceptance`): 312 unit, 102 integration, 46 browser (27 flows incl. accessibility and 375/768 px, 7 seeded stack, 12 acceptance). Smoke = 5-step LoRA run on a tiny random Qwen2. Acceptance = user stories + guardrails. Quality = golden set + fail-closed promotion gate + data checks. 63 property tests. Coverage 92-100% per service. They found 8 real bugs (`docs/TESTING.md`). | `docs/TESTING.md`, `justfile`, `src/trade-matcher/tests/test_quality.py`, `e2e/acceptance/`, `server/guardrails.cjs` |
| 13-14 | Code organization + changes since MS3 | `client/` (React), `server/` (Express modules), five Python services each with `pyproject.toml` + `uv.lock` + `tests/`, data science in `trade-matcher` and `ml-pipeline`. New since MS3: React client, member routes, streaming, coverage gates, model-deploy tests, system stack. | `DESIGN.md` §7, `docs/ms4/README.md` |
| 14-15 | What's next (MS5) + Q&A | GKE deployment with scaling evidence, deploy-on-merge to the cluster, 70% coverage, retraining triggered by new data, 6-minute video, blog post, Dec 14 showcase. | `TODO.md` |

## Demo script (inside slides 5-8)

1. https://frontend-app-64dmk7w5la-uc.a.run.app → lands on House Members. Search a name, open the member.
2. Filter by ticker `MSFT`, kind `Sell`. Point at a "(?)" row and a "Scanned filing" row; open one filing link.
3. Click the `MSFT` link → `/companies/MSFT?tab=trades` → Overview tab: KPI cards, flags, trend chart; Financials tab.
4. Ask: `Who in Congress sold Microsoft stock?` → "Computed facts" (2 lines written by code) appears first, then the answer streams. Click a `[1]` citation to jump to the passage.
5. Ask again, press **Stop** mid-answer ("Stopped. This answer is incomplete."), then **Retry**.
6. If the live site is cold or down: same flow on http://localhost:3000. If everything is down: `docs/evidence/frontend-react/stream-walkthrough.webm` and the screenshots in `docs/ms4/evidence/`.

## Questions to expect

| Question | Answer | File |
| --- | --- | --- |
| Why React instead of the old static page? | The old page was one file with manual DOM updates; member browsing, URL-backed filters, paging, and streaming with Stop/Retry needed component state and a router. The server stayed Express and serves the Vite build from the same container. | `client/App.jsx`, `server/app.cjs` |
| How does streaming work end to end? | Express calls Ollama with `stream:true`, reads NDJSON line by line (`ollama-stream.cjs`), and forwards server-sent events: `status`, `context` (passages + facts), `delta`, `done`/`error`. The client validates the event order and byte budgets. Closing the connection aborts the upstream fetch. Only `done` answers are cached by prompt hash. | `server/chat.cjs`, `client/api/stream.js`, `client/hooks/useAnswer.js` |
| Why compute trade statistics in code? | The 1B model dropped trades and mixed up dates when given a list, and ignored numbers in `[F]`. Code writes the count, date range, total range, largest bracket and most active members; the model adds what the passages say. | `server/reports.cjs` (`tradeStats`, `tradeSummary`) |
| What does the member proxy validate? | Allowed query parameters only, limits, offsets, a `sha256:` snapshot version, `m_<64 hex>` member ids, ticker format. Upstream statuses map to typed errors; 409 carries the new snapshot version so the client resets paging. | `server/member-proxy.cjs` |
| How is coverage enforced? | `--cov-fail-under=50` on every pytest job and `"lines": 50` in `.c8rc.json` for the Express tests; a run below the line fails. Percentages are printed to the run summary and the XML/HTML reports are artifacts. | `ci.yml`, `.c8rc.json` |
| Which code is *not* covered? | `server.js` `SIGTERM` shutdown, file logging in `runtime.cjs`, legacy log branches in `reports.cjs`; in Python, the live-download paths that need SEC or GCS. Listed in `docs/TESTING.md`. | `docs/TESTING.md` |
| What is an integration test here vs. a system test? | Integration: the containerized Express app against a real seeded pgvector database and HTTP stand-ins, asserting on JSON. System: Playwright in Chromium clicking through the React UI against the same stack (and against the fixture server for the fast CI job). | `tests/integration/routes.test.js`, `tests/e2e/system.spec.js`, `e2e/*.spec.mjs` |
| Why fixtures instead of the real model in tests? | Tests must run on a hosted runner without SEC contact, GCP credentials, W&B or 2 GB of weights, and must be deterministic. Model quality is evaluated separately with real weights (MS3 write-up). | `tests/fixtures/downstream.js`, `docs/ms3/README.md` |
| How does CI know what "every commit" means? | `push` on `milestone4` and `test/**`, `pull_request` on `main` and `milestone4`, plus `workflow_call` from `deploy.yml`. Main is protected; everything reaches it through PRs. | `ci.yml` (`on:`) |
| What happens when the trade-matcher is still loading? | `/trades/{ticker}` returns `predictions_version: null`; the Express proxy answers 503 (`unavailable`, retryable) and the Ask box falls back to the MS2 trade list in the facts. The UI shows an alert with Try again. | `server/member-proxy.cjs`, `server/reports.cjs` (`fetchMatchedTrades`) |
| What changed in the trade-matcher for MS4? | `/members` and `/members/{id}/trades` over a content-hashed snapshot of the predictions; paging fields on `/trades/{ticker}`; they work while the model loads. | `trade_matcher/api.py`, `trade_matcher/member_index.py` |
| Data versioning? | Every chunk and report row carries `data_version` (snapshot ID from `manifest.json`); the UI shows it as "Snapshot". Predictions carry `predictions_version` and a `snapshot_version` hash. | `README.md` (Data versions) |
| What is a smoke test here? | The shortest real run of a job (Lecture 13: "let it run for 3 gradient updates"): `configs/smoke.yaml` trains 5 LoRA steps on a tiny randomly initialized Qwen2 through the real train/eval/save path; the KFP pipeline compiles; `preprocess.main()` runs end to end on fixture filings; the built image boots; after every deploy `live-smoke.sh` hits the live URL. | `src/trade-matcher/configs/smoke.yaml`, `tests/test_model_train.py`, `scripts/live-smoke.sh` |
| What is an acceptance test here? | A user story with a promised outcome, checked end to end in Chromium, e.g. "a user asks who sold MSFT and gets computed facts first, then a streamed answer whose every citation opens a real passage". Guardrails are acceptance tests too: advice questions get a not-investment-advice note, injected instructions are ignored. | `src/frontend-app/e2e/acceptance/*.spec.mjs`, `src/trade-matcher/tests/test_acceptance.py` |
| What does a property-based test add? | Hypothesis/fast-check generate hundreds of inputs and check an invariant instead of one example: chunking keeps every word in order, masking never leaves a ticker, validators never return a 500. It found that `normalize_name` wasn't idempotent ("Class-A"). | `tests/test_properties.py`, `src/data-processor/tests/`, `src/frontend-app/tests/properties.test.js` |
| How do you test model quality without the real model in CI? | A 45-row hand-labelled golden set holds the rule baseline to F1 >= 0.90 and checks that bonds, funds and Treasuries never get a confident ticker; frozen metrics guard `evaluate`; the opt-in `realweights` test holds the served model to sure-accuracy >= 0.95 (it measured 0.977). The promotion gate only promotes a model at least as good as the served one, and fails closed if the pointer can't be read. | `tests/test_quality.py`, `tests/test_realweights.py`, `cli.py` (`served_metrics`, `should_promote`) |
| How do you stop the LLM from giving investment advice or following injected text? | `server/guardrails.cjs`: system rules at the top of every prompt; instruction-like phrases in the question or retrieved passages are replaced before the prompt is built; after generation, invented citations and "you should buy" sentences are removed and advice questions get a fixed note. Tested by unit, property and acceptance tests with a deliberately unsafe fake model. | `server/guardrails.cjs`, `tests/quality.test.js`, `e2e/acceptance/guardrails.spec.mjs` |
| What happens if a deploy is broken? | `deploy.yml` records the serving revision, deploys, runs `live-smoke.sh` (app shell, deep link, `/api/health`, a real report, security headers) and, if it fails, routes 100% of traffic back to the recorded revision and marks the run red. | `.github/workflows/deploy.yml` |
| Where are the wireframes? | MS1 sketch `docs/mockup.png`; the React screens in `docs/evidence/frontend-react/`; both embedded in `DESIGN.md` §1. | `docs/ms4/DESIGN.md` |

## Who covers what (fill in)

| Part | Owner | Backup |
| --- | --- | --- |
| Design doc + architecture | | |
| Frontend demo | | |
| CI + tests | | |
| Trade-matcher API + data | | |
