# CapitolGains React and Member Experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the member-first React UI, preserve company report utility, and make all request and streaming states visible and recoverable.

**Architecture:** React Router stores navigation/filter state in URLs; small feature components own independent requests. A shared HTTP helper, abort-aware hook and stream consumer prevent stale requests from contaminating another page. Express remains the only browser-facing API.

**Tech Stack:** React/React Router/Vite and Vitest/Testing Library, exact candidate versions in shared contracts. Plain CSS; existing palette/metadata/OG asset retained. No component framework or global store.

**Spec:** frontend design, designer review, master plan and shared contracts companion. Browser visual tests/evidence are integrated by P4, not a substitute for component behaviors here.

## Global Constraints

- Inherit all master constraints. Default route is House Members; no automatic first-member selection.
- Use the designer's exact state/scope labels below and coverage notes; do not add portraits/party/holdings or current-roster claims.
- Unknown metrics are not zero; disclosures are recorded ranges, and no lateness interpretation is shown.
- Preserve supplied source URLs only when HTTP(S); React text rendering, no dangerouslySetInnerHTML for data/model output.
- Only this lane edits package.json/package-lock.json. Coordinator owns Express/static route wiring, Docker/CI/browser harness.

## Review Focus

- Stale responses after member/ticker/filter changes cannot overwrite new data. R1/R2.
- Hostile member text and `javascript:` filing URLs remain inert. R2.
- Back/forward/direct links preserve filters and directory position without external-return redirects. R2.
- Missing margin, one-point trend, and unsupported report must not produce fake zeros, broken charts, or hidden trades. R1/R2.
- Stopped/interrupted/retried answers never look complete or leak into another route. R3.

## Task R1: React shell, request states and company-report parity

**Files:** create root `src/frontend-app/index.html`, `vite.config.mjs`, `vitest.config.mjs`, `.nvmrc`; update package/lock; create `client/main.jsx`, `client/App.jsx`, `client/styles.css`, `client/api/http.js`, `client/hooks/useResource.js`, `client/components/{AsyncState,TradesTable,Pagination,SourceLink,TrendChart}.jsx`, `client/features/companies/{CompanyPage,ReportOverview,FinancialsTable}.jsx`; tests `tests/ui/setup.js`, `app.test.jsx`, `companies.test.jsx`, `http.test.js`.

**Interfaces:** scripts/dependencies/routes exactly as contracts. `useResource(key,load)` returns `{status:'loading'|'success'|'error',data,error,retry}`; load receives `{signal}`; request identity guards late completion. `TradesTable({rows,showMember})` handles common trade rendering; `SourceLink({href,children,...props})` only renders safe external links. `CompanyPage` requests report/trades independently, not sequentially.

- [ ] Write failing tests `root_opens_member_directory`, `primary_navigation_has_two_destinations`, `company_report_preserves_metrics_sources_and_financials`, `report_failure_does_not_hide_trades`, `trade_failure_does_not_hide_report`, `unknown_margin_not_zero`, `empty_and_single_point_charts_safe`. Assert accessible headings/labels/source links and values from P0 report fixture rather than snapshotting the DOM.
- [ ] Select supported Node 22.22.2+ runtime; local Node 25 is outside target. Install exact additions with `npm install --save-exact`/`--save-dev --save-exact` from contract, keeping express/pg. Verify engine/peer compatibility, commit lockfile, set disjoint Node/Vitest test globs, and run `npm run test:ui -- tests/ui/companies.test.jsx`; expected assertions fail before components exist. No scaffold generator that overwrites the Express package.
- [ ] Implement router/shell, labeled navigation/current-route state, semantic local company tabs, independent request regions, Retry/empty handling. Preserve metadata and OG asset from original index. Vite proxies `/api` and `/health` to `http://127.0.0.1:3000`; browser always uses relative same-origin paths. Rewrite charts as React SVG with missing-value gaps, finite domains and accessible chart labels; financials supplies underlying data. Old Risks and Ask placeholder tabs are removed. Keep archived old files until integrated parity is verified, then delete legacy app.js/index/CSS entrypoints so only React runs.
- [ ] Add `useResource_aborts_and_ignores_late_results` and `request_error_includes_http_status_and_no_html_injection`. Assert unsupported report 404 shows “Financial report unavailable for this ticker” with supported choices and available ticker trades. Run `npm run test:ui -- tests/ui/app.test.jsx tests/ui/companies.test.jsx tests/ui/http.test.js`, `npm run test:server`, `npm run build`; expected all pass. Node test suite must not discover JSX/Vitest files.
- [ ] Commit `feat: migrate company reports to React with recoverable states` and obtain task review. Hand coordinator output directory, scripts and asset assumptions for Docker P3; don't edit Docker in parallel.

## Task R2: Member directory/detail, truthful trade rendering and navigation

**Files:** create `client/features/members/{MemberDirectory,MemberDetail,MemberFilters}.jsx`, `client/api/members.js`; extend router/shared trade components/styles; create `tests/ui/members.test.jsx`, `navigation.test.jsx`, `trades.test.jsx`.

**Interfaces:** `listMembers(params,{signal})`, `getMemberTrades(id,params,{signal})`, `getTickerTrades(ticker,params,{signal})` -> contract responses via getJson. All page two calls include version; UI never manufactures member IDs or uses raw name as a URL identifier.

- [ ] Write failing `directory_does_not_auto_select`, `member_links_use_server_ids`, `filters_reset_page_and_version`, `snapshot_conflict_restarts_with_filters`, `directory_back_restores_search_page`, `direct_member_url_has_safe_back_target`. Assert Directory H1 “House Members”; detail name/district, “Most recent recorded transaction”, distinct snapshot label; no party/current-service inference.
- [ ] Run `npm run test:ui -- tests/ui/members.test.jsx tests/ui/navigation.test.jsx`; expected missing member screens.
- [ ] Implement standalone directory/detail and URL-backed search/type/ticker/page state. Submit/clear search explicitly. Use result count, page range, Previous/Next; disable invalid navigation. Empty corpus, search miss, filtered miss, unloaded snapshot, unknown ID and transport failure each use distinct copy from designer review. On 409 reset offset/version, retain filters and announce “The trade dataset changed. Showing the first page of the new snapshot.” Unknown snapshot version is never formatted as a date. Clamp malformed URL parameters to a safe first page with a visible message instead of crashing.
- [ ] Extend shared trades: columns date, asset/ticker, type, reported amount range, optional member/owner, uncertainty and filing. Normal-contrast “Ticker match uncertain” / “Scanned filing” badges have native details explanations. Use “Date not reported”, unknown-value copy, “View filing”; row-specific accessible link names. Nullable `member_id` means plain member text. Unsupported tickers link to company Trades tab, keep available data visible. Add tests `hostile_text_inert_and_unsafe_links_disabled`, `unmatched_asset_and_unknown_amount_preserved`, `same_name_districts_distinct`, `no_lateness_or_holdings_claims`, `out_of_order_member_requests_ignored`, `unknown_ticker_retains_trades`.
- [ ] Run `npm run test:ui -- tests/ui/members.test.jsx tests/ui/navigation.test.jsx tests/ui/trades.test.jsx`; expected pass. Verify after route change focus moves to H1; after filters it stays on initiating control with result count announced. CSS ensures visible focus, reduced-motion skeletons, wrapped filters, labeled keyboard-scrollable table region with overflow hint. Commit `feat: add accessible member-first trade browsing`; review before R3.

Exact supporting copy: directory “House members found in the loaded disclosures. This is not a current House roster.” Detail “Amounts are reported ranges. Records may include amended or duplicate disclosures.” Member unavailable is not “has never traded.” Legacy report fallback is explicitly separate and never relabeled current matched results.

## Task R3: Stream consumer, scoped Ask and partial-result recovery

**Files:** create `client/api/stream.js`, `client/hooks/useAnswer.js`, `client/features/ask/{AskPanel,AnswerResult,SourcePassages}.jsx`; tests `tests/ui/stream.test.js`, `ask.test.jsx`; mount in member detail and company page.

**Interfaces:** `streamAnswer(input,{signal,onEvent})` and useAnswer attempt/state contract from shared interfaces. UI `AskPanel({ticker})` receives explicit company ticker only on company pages; member page has no inherited ticker. Route navigation unmount/cleanup aborts generation. `onEvent` discriminates exactly documented status/context/delta/done/error.

- [ ] Write failing parser tests for every event byte split, split emoji, CRLF, multiple events/chunk, heartbeat comments, HTTP errors/content-type mismatch, oversized frame, error terminal and EOF before terminal. Assert no terminal duplicate acceptance and no auto-retry. SSE parser consumes fields/data independent of network chunk boundaries and buffers until blank line; an unterminated SSE frame at EOF is not success.
- [ ] Run `npm run test:ui -- tests/ui/stream.test.js`; expected missing streamAnswer. Implement fetch POST, incremental decoder, frame cap, abort cleanup, 150s browser deadline and readable typed errors. Do not set a browser timeout shorter than server generation deadline.
- [ ] Write failing component tests `sources_before_text`, `stop_preserves_partial_and_sources`, `interruption_not_complete`, `retry_replaces_not_appends`, `route_change_ignores_late_delta`, `done_replaces_normalized_text`, `no_sources_not_blank_card`, `member_ask_no_hidden_company_scope`. Use barriers/test-controlled events, not arbitrary sleeps. Assert member scope copy remains visible and no request contains member/date filters not supported by backend.
- [ ] Implement retrieving/generating/complete/stopped/failed/no_sources states with immutable submitted question and resolved scope. Keep source passages available immediately; distinguish deterministic facts from generated prose. Citation labels link to expandable passages; parse only `[F]` and valid numeric references into anchors without HTML injection. Disable duplicate submissions during active attempt, expose Stop, then Retry. Use polite live region for stage/terminal messages, never per token; do not force-scroll readers. Member detail puts “Ask about company filings” disclosure after trades; company Ask below report/trade content with named ticker.
- [ ] Run `npm test && npm run build`; expected Node/UI suites and production build pass. Commit `feat: render streamed cited answers with stop and retry`; hand coordinator the screen paths, parser/state coverage and known visual-review needs. Do not capture mockup images as finished evidence; P4 captures actual built UI.
