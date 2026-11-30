# CapitolGains frontend, member browsing, and streaming

Date: November 29, 2026
Status: planning baseline with designer refinements; implementation not started

## Scope and intent

Daniel owns all four deliverables: a React frontend, explicit loading/error/empty states, robust streamed answers, and a useful House-member recent-trades view. A fresh screenshot or short demo is part of delivery. Daniel says submissions may be up to two days late. The target is therefore December 3 if the previously documented December 1 deadline applies; confirm the actual submission cutoff outside this implementation.

Keep this work focused on those deliverables and the tests, container changes, and documentation necessary to ship them together. Course-wide coverage targets, slides, GKE migration, retraining, and unrelated model changes are outside this scope.

## Current implementation

- `src/frontend-app/public/` contains vanilla JavaScript and CSS. Express serves it and provides report, search, answer, and ticker-trades endpoints.
- Express attaches Cloud Run identity tokens server-side. Keep that boundary.
- `/api/ask` retrieves passages and facts, constructs deterministic trade summaries, then calls Ollama with `stream: false`. A successful answer is cached by prompt and model hash. A model failure can return passages without an answer.
- `src/trade-matcher/trade_matcher/api.py` loads predictions into a ticker index and exposes only ticker-level trade browsing. Rows without matched tickers are excluded from that index.
- Member names and state/district exist in the disclosure schema. There is no canonical member ID, party data, or current-service roster.
- The fresh checkout has no production dataset, running database, embedding service, or loaded predictions. Existing evidence files can support explicit fixtures; they cannot establish that the live data pipeline works today.

## Approach

Recommended: React + Vite, with built assets served by the existing Express service. In development, Vite proxies `/api` to Express. Use separate modules for browser code, streaming chat handlers, and member proxy routes so parallel agents do not share files unnecessarily.

Alternatives considered: a standalone React service would add deployment/CORS configuration without helping these requirements; a full-stack framework replacement would also rewrite the established backend/auth boundary. Retaining vanilla JS would fail the React requirement. The recommended approach is the smallest architecture change that satisfies the scope.

All technical choices below are implementation proposals, not decisions Daniel has already made.

## Navigation and UI

Two primary destinations: **House Members** and **Companies**. Daniel selected House Members as the default landing page on November 29, 2026. Use shareable URLs for selected member/ticker and preserve browser back/forward navigation.

- House Members: searchable, paginated member list; selected-member heading; latest trade date and coverage note; recent trades newest first; buy/sell and ticker filters; clear page controls.
- This directory means filers observed in the loaded corpus, not a complete roster of current representatives. A current-member roster, portraits, party enrichment, and canonical person mapping are outside this delivery.
- Trade rows: transaction date, asset text/ticker, transaction type, reported dollar bracket, ownership when available, filing link, and match uncertainty/OCR indicators. Unknown values remain unknown. Dollar brackets are not exact purchase values.
- Companies: preserve supported reports, financial metrics, trend, flags, source links, and ticker trades. Link disclosure members to their member view. Only offer financial reports for the existing supported five tickers; a disclosed ticker may still have no financial report.
- Ask panel: keep the existing grounded single-turn question behavior; show the submitted question, request progress, facts/trade summary, streamed answer, and numbered source passages. Preserve the previous question/result until a replacement is clearly identified. Multi-turn model memory is not required for this delivery.
- Do not carry forward the misleading legal lateness indicator: current `days_to_disclose` is calculated against notification date, not verified filing date. Omit that interpretation from new UI; correcting the historical prediction corpus is separate work.
- Responsive tables can scroll horizontally on narrow screens. Inputs have labels, controls support keyboard use, errors are announced, and status updates use restrained live regions rather than reading every token.

## Loading, error, and empty behavior

Every independently fetched section has its own state. A failed trade request must not hide a valid report.

| Surface | Loading | Error/recovery | Empty |
| --- | --- | --- | --- |
| Member directory | Skeleton/list status | Inline message + Retry | No matching members + clear search |
| Member detail | Heading/table skeleton | Retry; distinguish unknown member from service unavailable | No trades in selected filters + clear filters |
| Company report | Report skeleton | Unsupported ticker or unavailable report + recovery | Explain missing metric/history locally |
| Ticker trades | Table status | Explicit unavailable/stale fallback label + Retry | No trades in loaded snapshot |
| Ask | Retrieving sources, then generating | Preserve sources and partial text; Retry/Stop | No supporting sources; do not fabricate an answer |

Abort obsolete requests and guard against late responses after navigation. A cancellation is not a generic error. A successful empty dataset is different from predictions still loading or an upstream failure. Snapshot/version and latest available trade date must make the meaning of “recent” clear.

## Member API contract

The Python service owns member grouping and pagination; Express provides same-origin `/api/members` and `/api/members/:id/trades` proxies and preserves useful status codes. Avoid downloading all ticker pages in the browser.

- Index all prediction rows by member before ticker filtering, alongside the existing ticker index. Build indexes as one snapshot and swap atomically. Preserve unmatched assets.
- Identity: opaque stable ID derived deterministically from normalized disclosed name plus state/district when present. Preserve display name. Do not claim this is a canonical legislator identity; disclose missing metadata and avoid speculative name merging.
- `GET /members?query=&limit=50&offset=0`: `{members:[{id,name,state_district,trade_count,latest_trade_date}],total,limit,offset,predictions_version}`. Count and latest date refer to the complete loaded member group, not the current page.
- `GET /members/:id/trades?limit=50&offset=0&ticker=&kind=`: `{member:{id,name,state_district},trades,total,limit,offset,predictions_version}`. Filter before paginating; default newest transaction date first, undated rows last, deterministic tie ordering. `kind` is buy/sell/exchange; no filter includes unknown transaction types.
- Return 503 when no prediction snapshot has loaded, 404 for an unknown ID in a loaded snapshot, and 200 with an empty list for a valid zero-result filter. Validate pagination and filters. Bounds prevent unbounded responses.
- Include `returned` and `has_more` alongside `total`. Preserve `predictions_version` as the source URI and add content-derived `snapshot_version`; subsequent page requests carry `version=<snapshot_version>`. If it changes, return a conflict and restart pagination rather than mix snapshots. A URI alone does not detect replacement at the same location. Directory limits are 1–100, trades 1–500, default 50.
- Keep existing ticker endpoints compatible. The prediction artifact may contain duplicate/amended disclosures; do not silently deduplicate economically distinct rows or imply audited totals.

## Streaming contract and robustness

Retain `POST /api/ask` JSON compatibility and add `POST /api/ask/stream` with `{query,ticker?}`. Browser `fetch` reads the response stream; native EventSource cannot POST this body.

Use SSE framing (`event: ...`, `data: <JSON>`, blank line). Events:

1. `status`: `{stage:"retrieving"|"generating"}`.
2. `context`: `{query,tickers,data_version,facts,trade_summary,results,model}` as soon as retrieval/facts are ready.
3. `delta`: `{text}` as Ollama emits content. Cached responses may send their complete text in one delta and should not simulate token generation.
4. `done`: `{answer,cached}` only after successful model completion; `answer` is the authoritative complete text.
5. `error`: `{code,message,retryable}` if the request cannot finish. Retain available context and partial output; never mark it complete or cache it.

Exactly one terminal event on an open connection. Validate before starting the stream so ordinary input errors retain HTTP status codes. Disable proxy buffering/caching where supported, flush headers, and use heartbeat comments during long model startup/prefill. Implement bounded upstream deadlines, HTTP checks, database pool error handling, output limits, and disconnect/Stop cancellation. Parse Ollama NDJSON across arbitrary byte boundaries with incremental UTF-8 decoding; reject premature EOF without its completion marker. Apply equivalent safe parsing to SSE in the browser.

Cache only complete answers under the existing prompt/model key. Show retrieval context before generation; token streaming does not shorten model prefill. Do not automatically retry a partially streamed generation. Test unsupported-company input so the active company is not silently substituted for an explicit out-of-coverage request.

Treat cache failures as optional-cache failures rather than discard a valid generated answer. Preserve complete text formatting consistently across token boundaries. Existing trade-summary fetches are limited to 500 rows; either paginate through the full eligible set or label summaries as covering only the returned sample. Do not imply member/date filtering that the question handler does not perform. Member-view Ask prompts must state that limitation rather than pretend selected-member context is supported.

## Parallel implementation ownership

After design approval, execute a dependency-aware plan:

1. Frontend agent: React/Vite, browser components/styles, all async states, member navigation, stream consumer and UI tests. Own browser assets, package/build configuration, frontend Dockerfile. Integrate against the contracts above using fixtures.
2. Chat agent: streaming service/module, retrieval/generation robustness, compatibility handler and Node tests. Avoid frontend assets and package changes; request new dependencies through the coordinator.
3. Member agent: Python indexes/routes/tests and a separate Express proxy module. Avoid browser files and chat/server integration edits.
4. Coordinator: wire Express modules, review interfaces, resolve package/integration needs, validate the combined build, capture evidence, and write delivery notes.

Agree exact exported module signatures before editing. Use one integration checkout with explicit file ownership, or native isolated checkouts where available; never let two agents rewrite `server.js` concurrently. Review each result before integration.

## Verification and evidence

- Preserve the existing Node behavior tests and relevant Python API tests.
- Add behavioral tests for member identity, all-row indexing, sorting, filtering, pagination, unloaded snapshot, and missing members.
- Test stream byte splitting, UTF-8, upstream status failures, deadlines, premature EOF, cache completion rules, disconnect cancellation, and partial-result preservation.
- Test browser states and navigation races using controlled API fixtures. Check sources and rendered text remain safe with untrusted content.
- Build production React assets and verify Express serves assets, API paths, health, and deep links correctly. Verify container configuration retains server-side auth and runtime `PORT` handling.
- Run a browser walkthrough at desktop and mobile sizes: member search/detail, company report, streamed answer, cancellation, retry, empty filters, and service failure.
- Save fresh evidence under `docs/evidence/`: at minimum a member page screenshot, report screenshot, and streamed-answer screenshot; optionally a brief recording. Label fixture-backed evidence explicitly. A live end-to-end claim requires actual database, model, and prediction services.

Acceptance: React production build works in the existing service; all four scoped deliverables are demonstrated; relevant tests pass; partial failures and missing datasets are visibly explained; evidence is fresh and reproducible. Deployment to the shared live service is a separate final action after the implementation is reviewable.

## Designer refinements incorporated for implementation planning

Read `frontend-design-review.md` alongside this design. Its seven pre-build recommendations are included in the implementation plan:

- Use separate `/members` and `/members/:id` screens. Preserve directory and detail state in URL query parameters, do not auto-select a member, and keep financial tabs within Companies.
- Keep member trades first. Member detail has an optional company-filings Ask disclosure below the table with explicit scope copy; it never inherits the previously viewed company's ticker. Company Ask uses its named company scope.
- Distinguish “Most recent recorded transaction” from “Snapshot”; do not infer update time from either. Use the review's coverage, amount-range, missing-data, and recovery copy.
- Add nullable `member_id` to ticker trade rows for safe cross-navigation. Unsupported financial reports must not hide available ticker trades.
- Use normal-contrast uncertainty badges, keyboard/touch explanations, safe filing links, and expandable numbered passages. Remove legacy lateness claims throughout the migrated interface.
- Define stopped, interrupted, retry, and no-source states explicitly. Partial text and available context survive failure; a retry replaces an attempt rather than append to it.
- Verify keyboard focus, 375px page containment, table-region scrolling, reduced motion, and status announcements. Capture actual rendered screens and streaming behavior.

## Switchover constraint

Daniel confirmed on November 29 that nobody currently uses the project and downtime during a necessary switchover is acceptable. Prefer a simple ordered trade-API then frontend deployment with rollback revisions recorded. Do not add a zero-downtime migration architecture. Planning may investigate live service/data access; this planning task does not execute a production deployment.
