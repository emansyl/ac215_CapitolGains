# CapitolGains Frontend and Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a React application that opens on House Members, exposes recent recorded trades, handles asynchronous states explicitly, and streams grounded answers with reproducible visual evidence.

**Architecture:** Keep Express as the same-origin backend and Cloud Run authentication boundary; serve a Vite-built React client from that service. Build a prediction-snapshot member index in the existing Python API, independent of matching/model readiness. Run three implementation lanes after a small coordinator-owned extraction task, then integrate and verify together.

**Tech Stack:** Node 22, CommonJS Express/pg backend; React, React Router, Vite; native fetch/SSE; Python 3.12+, FastAPI; Node test runner, Vitest/Testing Library, pytest, Playwright. Exact verified dependency candidates and scripts are below.

**Spec:** `docs/frontend-member-streaming-design.md` plus `docs/frontend-design-review.md`. Read both before implementing. Companion workstream plans: `2026-11-29-capitolgains-members.md`, `2026-11-29-capitolgains-chat.md`, `2026-11-29-capitolgains-react.md`, in this directory. Shared interfaces: `2026-11-29-capitolgains-contracts.md`. Operational procedure: `2026-11-29-capitolgains-rollout.md`.

## Global Constraints

- House Members is the default landing page; Companies is the second primary destination.
- Preserve supported reports, financial metrics, trend, flags, source links, and ticker trades.
- This directory means filers observed in the loaded corpus, not a complete roster of current representatives.
- Unknown values remain unknown. Dollar brackets are not exact purchase values.
- Multi-turn model memory is not required for this delivery.
- Do not carry forward the misleading legal lateness indicator.
- Cache only complete answers under the existing prompt/model key.
- A failed trade request must not hide a valid report.
- Do not silently deduplicate economically distinct rows or imply audited totals.
- Daniel permits downtime during a necessary switchover; no blue/green or database migration architecture is required.
- This task produces a plan, not a deployment. Execution keeps the existing Cloud Run architecture, model, and data pipeline.

## Review Focus

These five conditions need explicit coverage beyond the original happy-path design:

1. URL query or row text contains hostile markup/links: text stays inert; only HTTP(S) filing/source links are actionable. React task R2.
2. A snapshot pointer is overwritten at the same URI while paging: old-version requests receive 409; UI resets pagination and announces the change. Member task M1 and React task R2.
3. A route changes while a multibyte model token is in transit: obsolete text never reaches the new page; upstream work is aborted and no incomplete cache entry is written. Chat task C2 and React task R3.
4. SEC rules/model startup fails while precomputed predictions are valid: member and ticker browsing still work. Member task M2.
5. A cached/generated answer is valid but cache persistence fails: the answer remains usable; stream completion is not misreported as model failure. Chat task C1.

## Planning findings: evidence and boundaries

Investigated November 29, 2026. These are observations at planning time, not release checks:

| Area | Observed | Consequence |
| --- | --- | --- |
| Repository | Fresh clone of `emansyl/ac215_CapitolGains`, base `415fa47`; feature branch `feat/frontend-member-streaming` | No product changes yet. Preserve the design documents already present. |
| Public frontend | `/health` and `/api/report/NVDA` returned 200; report `data_version=139f9cc7e3db` | Existing report pipeline is usable through the public backend; direct DB access remains unverified. |
| Public trade API | `/trades/NVDA?limit=1` returned 200, total count 194; health progressed from starting to loading; 3,017 ticker groups loaded | A real prediction snapshot exists. Do not equate model loading with unavailable browsing. |
| Prediction source | `gs://capitolgains-512204-models/trade-matcher/pipeline/tm-20261109-161156/trade_matches.jsonl` reported by live API | URI is an observed source reference; object download and bucket metadata access were not verified. |
| Cloud CLI | Installed; current login cannot refresh without reauthentication; configured project is not CapitolGains | Use explicit project `capitolgains-512204`, region `us-central1`; never rely on ambient config. Do not inspect secret values. |
| Local tools | Node 25.6.1, npm 11.9.0, uv 0.11.33 installed; Docker daemon says it is manually paused | Use supported Node 22 runtime for chosen test/build tooling. Docker image verification is a separate environment prerequisite. |
| Local data | No production corpus/database in checkout | Hermetic fixtures unblock all implementation lanes. Live validation is a release gate, not a prerequisite for writing components. |

## Implementation choices

- Keep JavaScript/JSX; do not add TypeScript migration, a global store, a UI kit, or a second web service.
- Use React Router for URL state. `/` redirects to `/members`; `/members/:id` is a standalone detail page; `/companies/:ticker?tab=overview|financials|trades` hosts company pages. `/companies` redirects to `/companies/AAPL`.
- Use server-validated offset pagination for immutable prediction snapshots. Add `snapshot_version` as a content hash; retain legacy `predictions_version` source URI. See companion contract for exact names.
- Default page size 50; member directory max 100, member/ticker trades max 500. Search uses a named submit button and URL parameter, avoiding a new debounce/race policy.
- Do not expand this work into a canonical member roster, holdings calculation, disclosure-date backfill, or model-quality project.
- Trade summaries remain bounded to 500 returned rows per ticker, with explicit sample/coverage wording when count exceeds returned rows. No hidden full-corpus pagination for chat.
- Do not silently show legacy MS2 trades as matched predictions. If used as fallback, put them in a separately labeled “Trades in this company report” section with their own version; unavailable matched trades retain Retry.

## File and ownership map

Paths below are relative to the repository root. New modules are intentional boundaries, not a wholesale backend rewrite.

| Owner | Files | Responsibility |
| --- | --- | --- |
| Coordinator | `src/frontend-app/server.js`, `server/app.cjs`, `server/runtime.cjs`, `server/reports.cjs` | Composition, routes, static assets, runtime dependencies; preserve public exports through facade |
| Chat agent | `server/chat.cjs`, `server/upstream.cjs`, `server/ollama-stream.cjs`, `server/answer-cache.cjs`, `tests/chat*.test.js`, `tests/upstream.test.js` | Shared JSON/stream answer pipeline, resource limits, cache, parser |
| Member agent | `src/trade-matcher/trade_matcher/member_index.py`, `api.py`, `tests/test_members.py`, relevant existing API tests; `src/frontend-app/server/member-proxy.cjs`, `tests/member-proxy.test.js` | Snapshot and member/ticker contracts, BFF proxy |
| Frontend agent | `src/frontend-app/client/**`, root `index.html`, `vite.config.mjs`, `vitest.config.mjs`, `tests/ui/**`, `package.json`, `package-lock.json`, `.nvmrc` | React shell, reports, members, stream consumer, component tests and dependency manifest |
| Coordinator after integration | frontend `Dockerfile`, `.dockerignore`, `.gcloudignore`; `.github/workflows/ci.yml`; `e2e/**`, `playwright.config.mjs`, docs/evidence, deployment scripts | Production packaging, browser tests, CI, release procedure |

Only the coordinator edits `server.js`, `server/app.cjs`, and CI/deployment files. Only the frontend agent edits package/lock files; other agents request dependencies through the coordinator. Chat/member modules use built-ins and existing Express/pg. Never let agents run `git add .` or commit another lane's files. Do not push or merge unfinished lanes into `main`: merges trigger a broad deploy today.

## Dependency and execution graph

```text
P0: contracts + hermetic fixture shapes (coordinator)
  -> P1: server factory/extraction seam (coordinator)
       -> M1 -> M2 -> M3  member snapshot/API/proxy  ┐
       -> C1 -> C2        JSON robustness/stream   ├-> P2 composition -> P3 image/CI -> P4 browser/evidence -> P5 rollout
       -> R1 -> R2 -> R3  React/reports/members/Ask ┘
```

Agents start together after P1, consume the same frozen contract, and test against fakes. R1 can start with fixtures while M/C modules are being built. Each task uses test-first behavior checks, a scoped commit, and a fresh review before the lane proceeds. The coordinator resolves a contract mismatch in the shared document before either side implements divergent behavior. With four slots, retain the coordinator plus three workers; queue review jobs or use freed slots, rather than spawning extra uncontrolled workers.

Read the required execution skill before dispatch. Use the supplied parallel-agent method, not a new execution-method questionnaire. Keep the existing integration checkout; workers have exclusive file ownership. If execution policy requires separate checkouts, use the native orchestration worktree capability and integrate lane commits; do not create child checkouts through shell commands.

## Task P0: Freeze contracts and test fixtures

**Files:** shared contracts companion document; create `src/frontend-app/tests/fixtures/report.json`, `predictions.jsonl`, `context.json`; create `src/trade-matcher/tests/fixtures/member_predictions.jsonl`.

**Interfaces:** fixture objects implement the companion contract, including optional/null fields. No runtime fixture flag is introduced into the production app.

- [ ] Read spec, review, and companion contracts. Record any necessary interface changes in all consuming task interfaces before coding.
- [ ] Derive a sanitized report fixture from tracked `docs/evidence/report_NVDA.json`, preserving its schema and source/version attribution. Use explicitly synthetic member names in a small prediction fixture: multiple tickers, one unmatched asset, partial sale, missing amount/type/date, OCR/unsure row, duplicate-looking rows, same name/different districts, missing member, and a ticker outside the five reports.
- [ ] Make a written fixture manifest in `tests/fixtures/README.md` distinguishing historical report evidence from synthetic rows. Nothing in evidence may present synthetic rows as live observations.
- [ ] Validate JSON/JSONL syntax with Python standard library; expected all files parse. Commit `test: define report and member contract fixtures` with these files only.

## Task P1: Extract a testable server composition seam

**Files:** modify `src/frontend-app/server.js`; create `server/runtime.cjs`, `server/reports.cjs`, `server/app.cjs`, `tests/app.test.js`. Move helpers without changing their existing exported signatures. No other lane edits these files.

**Interfaces:** `createRuntime({env,fetchImpl,logger}={}) -> Runtime`; `createReportService(runtime) -> {report,getReport,retrieve,factsForTickers,...legacyHelpers}`; `createApp({reports,chat,members,logger,staticDir,publicConfig={demo_data:false}})->expressApp`. Exact service signatures live in the contracts companion. Importing a module does not create logs, a pool, or a listener. The `server.js` CLI composes real services and binds `PORT || 3000`; facade exports preserve the current Node helper tests.

- [ ] Write `createApp_isolated_instances_and_health`: use fake services, assert `/health` returns `{status:"ok"}` without DB/model calls; assert two factories do not share dependencies; assert `require('./server')` has no startup/listening side effects. Add `unknown_api_is_json_404` and `unexpected_errors_are_json`.
- [ ] Run `cd src/frontend-app && node --test tests/app.test.js`; expect failure because factories do not exist.
- [ ] Extract runtime/report helpers, compose injectable route handlers, and preserve old behavior tests. Use `require('node:path')` paths relative to `__dirname`, never the launch working directory. Centralize JSON/body errors (`express.json({limit:'16kb'})`, malformed JSON -> 400, oversized body -> 413). Pool startup is lazy; attach `pool.on('error', logger)` and close on SIGTERM. Do not expose connection strings or Google tokens in errors/logging.
- [ ] Run `node --test tests/server.test.js tests/app.test.js`; expect existing helper tests and new isolation/routing tests pass. Until P2, default composition serves the old public UI and old behavior so this commit remains runnable.
- [ ] Commit `refactor: isolate frontend server composition` and dispatch three lanes with their companion plan and fixed file ownership.

## Task P2: Compose the completed contracts and production React routes

**Files:** modify `server/app.cjs`, `server/runtime.cjs`, `server.js`; tests `tests/app.test.js`, `tests/server.test.js`.

**Interfaces:** mount `members.router`, `chat.ask`, `chat.stream`; serve React `dist` created by R1; preserve `/api/report`, `/api/search`, `/api/ask`, `/health` compatibility.

- [ ] Add `app_composes_member_and_stream_routes` using the real routers with fake runtime services. Assert `/api/members` and `/api/ask/stream` exercise injected services, not real network. Add `spa_deep_links_return_html_but_api_and_assets_do_not`: `/members/id` gets HTML; `/api/unknown` gets JSON 404; `/assets/missing.js` gets 404, never index HTML.
- [ ] Run `node --test tests/app.test.js`; expect composition assertions fail before integration.
- [ ] Wire new modules. Register API/health routes first, API 404 next, built asset serving next, and HTML fallback only for recognized client page routes accepting HTML. Add GET `/api/config` returning injected `publicConfig` (production `{demo_data:false}`, test-only harness `{demo_data:true}`). Keep source map files out of production artifact unless explicitly wanted. Serve `index.html` with revalidation and hashed assets with long cache lifetime. Do not keep the old app.js active beside React.
- [ ] Run `npm test && npm run build`; expect all Node/UI tests and Vite build pass. Test server start from a different working directory. Commit `feat: integrate member browsing and streaming React app`.

## Task P3: Package and gate the production application

**Files:** frontend `Dockerfile`, `.dockerignore`, `.gcloudignore`; `.github/workflows/ci.yml`; `src/frontend-app/README.md`; root `.gitignore`; `scripts/run_tests.sh` only if its frontend invocation needs updating.

**Interfaces:** production image contains `dist`, server entrypoint/modules, runtime node_modules; no Vite dev server. `npm test` is Node plus UI tests, not browser tests. `npm run test:e2e` is a separate job.

- [ ] Extend image smoke tests: custom `PORT=3000`, `/health`, `/members`, `/members/example`, built JS asset, invalid JSON/empty query 400, and unknown API 404. Check `GET /` redirects or serves an app that lands on Members.
- [ ] Record the old Dockerfile cannot build/serve React assets. Use supported Node 22.22.2+ for build/tests. Implement multi-stage Docker: `npm ci` + `npm run build`, separate runtime `npm ci --omit=dev`, copy `server.js`, `server/`, `dist`, and public assets emitted by Vite. Ignore node_modules/dist/logs/evidence in build context where appropriate; ensure `.gcloudignore` does not exclude client/config files needed to build.
- [ ] Update CI node job to `npm ci`, `npm test`, `npm run build`. Add a separate Playwright Chromium job with `npx playwright install --with-deps chromium` and artifacts on failure; retain current Python checks, Docker image build, and existing system tests. Add no course-wide coverage threshold in this scope; upload relevant coverage output if generated. Browser tests use the built app and fake upstreams, never production credentials.
- [ ] Run `npm test`, `npm run build`, targeted Python API suite, and `docker build -t capitolgains-frontend:local src/frontend-app` from repo root. If Docker remains paused, record it as unverified; do not claim an image passed. Commit `build: package React frontend and gate browser behavior`.

## Task P4: Verify complete flows and produce evidence

**Files:** create `src/frontend-app/playwright.config.mjs`, `e2e/fixture-server.cjs`, `e2e/flows.spec.mjs`, `e2e/stream.spec.mjs`; `docs/evidence/frontend-react/README.md` and evidence artifacts.

**Interfaces:** Playwright starts `node e2e/fixture-server.cjs` on a dedicated loopback port. This harness calls the production `createApp` with deterministic services and `publicConfig:{demo_data:true}`, serves the actual `dist`, and exposes that same flag through `/api/config`. It must not be the production CLI entrypoint. Upstream streaming tests in C2 exercise real HTTP bytes independently; a browser-only mocked response is not the sole proof of streaming.

- [ ] Write failing browser flows with actual navigation/assertions: directory search -> member detail -> ticker trade page -> supported company report -> Back restores filters. Assert unsupported company report retains trades. At 375px assert `document.documentElement.scrollWidth <= innerWidth`, uncertainty/source access remains available, and keyboard focus reaches the detail heading and filter controls.
- [ ] Write `sources_arrive_before_answer_and_stop_retry`: delayed chunks, context visible before first text, Stop retains partial text/incomplete label, Retry replaces text, abrupt EOF shows interruption, route navigation blocks late deltas. Include loaded-empty, service-unavailable, 404 member, and snapshot-conflict fixtures. Override config keeps a visible “Demo data” marker in captures.
- [ ] Run `npm run build && npm run test:e2e`; expect Chromium flows pass against built assets. Inspect screenshots manually for clipped names/columns/status/source labels; use real browser automation for visual review, respecting the active browser tooling. Fix layout within scope and rerun affected checks. Have a fresh reviewer assess code/contracts and a designer inspect built screenshots; close material findings.
- [ ] Capture desktop member detail, company report, completed answer, and 375px member screenshot. Record a short stream walkthrough if recording tools are available; otherwise retain timed HTTP/browser trace evidence plus the requested fresh screenshots. Store a deterministic reproduction command, fixture/live labels, snapshot identifiers, commit, viewport, and what was actually verified in README. No fabricated live claims.
- [ ] Once live access is restored, repeat the bounded live smoke in the rollout companion against the deployed revisions. Do not repeatedly generate uncached answers solely for screenshots. Commit `test: demonstrate member flows and streaming recovery` with intentional evidence files only.

## Task P5: Roll out with an ordered switchover

**Files:** narrowly modify `src/deployment/3_deploy.sh` timeout/project behavior and `2_build_images.sh` project flags; add `src/deployment/7_deploy_frontend_upgrade.sh` only if needed for the selective release; update deployment README.

**Interfaces:** deployment uses existing secret references and service accounts. No database/schema migration, corpus regeneration, training, or model upgrade is needed. Runbook below is authoritative for release order and fallback.

- [ ] Add a shell syntax/static invocation test or captured dry command construction verifying every relevant `gcloud` call selects `--project capitolgains-512204` and the intended region. Avoid shell tests that merely mirror string literals; a fake gcloud executable should record arguments and prove only frontend/trade API are selected in the selective path.
- [ ] Implement selective build/deploy of trade-matcher then frontend-app, preserving existing env/secrets/Cloud SQL bindings. Set frontend and LLM request timeouts to 180 seconds if current values are smaller than application deadlines; do not replace unrelated env variables using an incomplete `--set-env-vars`. Existing broad CD path must also preserve these changes or a later merge will regress them. Do not add a second autonomous deployment trigger competing with `deploy.yml`.
- [ ] Run `bash -n` for changed scripts, fake-gcloud invocation tests, and the release checklist. Recheck active image/revisions, DB/report readability, prediction snapshot, and model availability through the authorized cloud session. Reauthentication is a prerequisite for real deployment, not proof the project is broken.
- [ ] Execute one release path only (existing main CD or explicit selective deployment), record actual revisions, run live checks, and rollback on the criteria in the rollout companion. Downtime is acceptable; continuing with wrong data or broken streams is not.
- [ ] Commit `deploy: support bounded frontend and member API switchover`. Report exact tests, evidence, deployed URL/revisions if deployed, and remaining limitations. If delivery is a PR, link it through the host tools; do not merge merely because checks pass without the session's release authorization.

## Completion gates and sequencing

| Gate | Evidence required | Who owns resolution |
| --- | --- | --- |
| Contract freeze | All three lanes name identical fields, module signatures, error/terminal semantics | Coordinator |
| Lane review | Task-specific behavioral checks green, no cross-owned edits, scoped commit reviewed | Lane owner + fresh reviewer |
| Integrated build | Node/UI/Python API checks and production build pass | Coordinator |
| Container/browser | Image runs; deep routes work; real HTTP stream framing and Chromium recovery work | Coordinator |
| UX evidence | Desktop/mobile inspection and fresh captures; explicit fixture/live labels | Frontend + designer |
| Live release | Correct project, revisions recorded, data/report/model checks, incremental uncached response seen | Coordinator |

Run focused tests while building; run broader relevant checks once after integration. A new change/failure justifies rerunning the affected set. Do not run unrelated ML training tests, redownload multi-GB models, or rebuild unchanged model images to verify JSX.

The likely critical path is P0/P1 -> React lane -> integration/browser evidence. Member and chat lanes should finish while UI work proceeds. Do not promise calendar duration before the first working integrated build; cloud reauthentication and Docker availability are release dependencies, not reasons to stall the three lanes.

## Plan self-review

- Scope mapping: React/states -> R1/R2; member view -> M1/M2/M3/R2; robust streaming -> C1/C2/R3; fresh evidence -> P4; deployment compatibility -> P3/P5.
- All seven designer recommendations map to route hierarchy R1/R2, Ask scope R3, date/source copy R2, IDs M1/M2/M3, uncertainty R2, stream state C2/R3, and mobile/focus P4.
- All five Review Focus conditions have named tests in their owning companion tasks.
- Shared signatures, enums, pagination fields and SSE events are defined once in the contracts companion. Plan steps refer to those exact interfaces.
- No implementation result is claimed by this plan. No product code, dependency install, cloud deployment, or pipeline run was performed during planning.

## Execution handoff

Review this plan and its companions, then execute through the already requested parallel agents. Do not reopen settled navigation/scope questions. Investigate operational access as a planned release prerequisite. Bring back only a changed product requirement, a consequential contract conflict, or an external blocker that actually needs Daniel.
