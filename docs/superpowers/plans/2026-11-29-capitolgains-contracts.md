# Frozen implementation interfaces

Planning date: November 29, 2026. Companion to the implementation plan, not an implemented API. Paths relative to `src/frontend-app` unless stated. The coordinator approves any change here before consumers diverge.

## Runtime and service boundaries

Keep CommonJS for Node; Vite/Vitest config and browser code use ESM. Backend modules import pure helpers, never the composed `server.js` facade.

```js
// server/runtime.cjs
createRuntime({env = process.env, fetchImpl = globalThis.fetch, logger} = {})
// -> {pool,fetchImpl,authHeaders,logger,config,close}
// authHeaders(url, {signal} = {}) -> Promise<Record<string,string>>
// config: embedderUrl, llmUrl, tradeApiUrl, model (gemma3:1b)

// server/reports.cjs
createReportService(runtime)
// -> {report,retrieve,factsForTickers,getReport,search,...legacyHelpers}
// report(ticker,{signal}={}) -> Promise<reportRow|null>
// retrieve(query,tickers,{signal}={}) -> Promise<Source[]>
// factsForTickers(query,tickers,{signal}={}) -> Promise<{facts:string|null,summary:string|null}>
// getReport(req,res), search(req,res): Express handlers

// server/answer-cache.cjs
createAnswerCache({pool,logger})
// -> {get(key,{signal}={}),set(key,answer,{signal}={})}
// get -> Promise<string|null>, set -> Promise<void>; service handles failures as optional

// server/chat.cjs
createChatService({retrieve,factsForTickers,cache,fetchImpl,authHeaders,llmUrl,model,logger,limits,generate})
// -> {prepare(input,{signal}),answer(context,{signal,onDelta}={})}
// prepare -> Promise<Context>; answer -> Promise<{answer:string,cached:boolean}>
// onDelta(text:string) -> Promise<void>, awaited for backpressure
createChatHandlers({service,logger,limits}) // -> {ask(req,res),stream(req,res)}
validateAskInput(body) // -> {query:string,ticker?:string}, throws typed input error
resolveScope(query,ticker) // -> {tickers:string[]}, throws typed scope error

// server/member-proxy.cjs
createMemberProxy({baseUrl,authHeaders,fetchImpl,logger,timeoutMs=20000})
// -> {router:express.Router,tickerTrades(req,res)}
// router mounted at /api/members; tickerTrades mounted at GET /api/trades/:ticker

// server/app.cjs
createApp({reports,chat,members,logger,staticDir,publicConfig={demo_data:false}}) // -> Express app
// chat is handlers above; members is proxy above; staticDir is absolute dist path
```

Factories do not start listeners; runtime owns one bounded pool, created lazily on first database operation (not merely importing the facade for helper tests). The compatibility `app` export may lazily construct a default app but must not connect to DB or write logs at import. Only CLI shutdown closes real resources. Logger is `(event:string, fields?:object)=>void`, must tolerate sink failure and never log tokens, connection strings, or full source prompts. Retain legacy `log(message)` wrapper only for facade compatibility. Existing exported pure helper names stay available from `server.js`; `reports.cjs` exports `buildPrompt` and `answerKey` as pure named functions alongside its factory so chat imports them without composing an app. Re-export rather than duplicate.

`generate` is an optional test seam `(prompt,{signal,onDelta})=>Promise<string>` returning complete raw text; production default is built inside chat.cjs with injected fetch/auth/model configuration. C1 may keep a bounded buffered default while preparation/cache tests inject this seam; C2 replaces the production default with the incremental Ollama decoder. Only the final C2 implementation is integrated for release. `publicConfig` is constructed by the production CLI as `{demo_data:false}`; the test-only harness supplies true. It is not an env toggle that can silently put fixtures into production.

Typed service errors carry `{code,message,status,retryable}` and optional available `context`; never carry secrets to the client. All new BFF HTTP errors serialize `{error:message,code,retryable}`. Proxy snapshot conflicts additionally preserve `snapshot_version`. Existing JSON `/api/ask` retains its context-plus-error shape after generation failure.

## Member and ticker HTTP contract

Backend `GET /members` and `/members/:id/trades` are proxied to `/api/members` and `/api/members/:id/trades`. Ticker routes remain `/trades/:ticker` and `/api/trades/:ticker`.

```js
Member = {id:string,name:string,state_district:string|null}
MemberSummary = {...Member,trade_count:number,latest_trade_date:string|null}
Page = {
  total:number,returned:number,has_more:boolean,limit:number,offset:number,
  predictions_version:string, // existing source artifact URI, compatibility field
  snapshot_version:string    // 'sha256:' + hex digest of actual JSONL content
}
TradeRow = {
  ...originalPredictionFields, // retain legacy extra fields, including days_to_disclose
  row_id:string,member_id:string|null,
  ticker:string|null,member:string|null,state_district:string|null,
  asset_text:string,txn_type:string|null,trade_date:string|null,
  notification_date:string|null,amount_range:string|null,owner:string|null,
  filing_url:string|null,unsure:boolean,ocr:boolean
}
```

Member directory params: `query` trimmed, max 100 characters; `limit` default 50, 1–100; `offset` integer >=0; `version` optional on first page, required when offset >0. Response `{members:MemberSummary[],...Page}`. Order by normalized name, normalized district, ID; missing district stays separate. Search is case-insensitive name substring. `trade_count` counts recorded rows, not deduplicated unique transactions. Member path IDs full-match `m_[0-9a-f]{64}`; malformed IDs return 422, valid absent IDs return 404. Version full-matches `sha256:[0-9a-f]{64}` when supplied.

Member trades params: `limit` default 50, 1–500; `offset`; `version`; optional `ticker` and `kind=buy|sell|exchange`. Response `{member:Member,trades:TradeRow[],...Page}`. No kind filter includes unknown types; no ticker filter includes unmatched rows. `P` -> buy; `S` and `S (partial)` -> sell; `E` -> exchange. Date descending with malformed/missing dates last, tie by row_id. Filtering precedes totals/paging. Ticker input trimmed/uppercased, then full-match `[A-Z][A-Z0-9.\-]{0,9}`; do not remove invalid characters to produce another ticker.

Ticker trades: preserve default limit 50 and existing `ticker,count,predictions_version,trades,include_unsure` semantics; add `...Page`, `offset`, `version`. `count === total` before slicing and after include_unsure filter. Add IDs to each row. The BFF default becomes 50 for paged UI; callers needing 500 pass it explicitly. All page-two callers must supply version.

Member endpoint status rules: 503 no snapshot, 409 supplied version differs (checked before ID lookup), 404 unknown member, 422 invalid params, 200 valid empty snapshot/search/filter. Preserve legacy ticker 200-empty startup compatibility, but `snapshot_version:null` and `predictions_version:null` identify unavailable data; BFF returns 503 for this legacy unloaded shape so the new UI cannot call it empty. A loaded empty snapshot always has both non-null version fields. Duplicate query keys/array/object query values are invalid, not coerced.

Python module `trade_matcher/member_index.py`:

```python
member_id_for(name: str | None, district: str | None) -> str | None
build_snapshot(rows: list[dict], source_uri: str, content_digest: str) -> PredictionSnapshot
directory_page(snapshot: PredictionSnapshot, *, query: str, limit: int, offset: int) -> dict
member_trade_page(snapshot: PredictionSnapshot, member_id: str, *, ticker: str | None,
                  kind: str | None, limit: int, offset: int) -> dict
ticker_trade_page(snapshot: PredictionSnapshot, ticker: str, *, include_unsure: bool,
                  limit: int, offset: int) -> dict
```

Snapshot holds immutable nested rows/indexes; helpers serialize fresh dictionaries. API validates params/version, captures one snapshot, then calls these helpers. `state.snapshot: PredictionSnapshot|None` is the sole publication point. `load_predictions` accepts old pointer/direct JSONL formats, builds off to the side, publishes once; a reload failure retains the old snapshot.

Identity normalization: Unicode NFKC, casefold, whitespace collapse; district also whitespace/case normalized. Preserve punctuation, name order, titles, and disclosed display strings. `member_id='m_'+sha256(JSON.stringify(['v1',normalizedName,normalizedDistrictOrNull]))`; equivalent canonical JSON in Python uses explicit compact separators and UTF-8. Missing/blank/non-string name yields null; no synthetic member entry. Different/missing districts do not fuzzy-merge. IDs identify disclosure groups, not canonical people.

Row ID: hash canonical source fields (all original fields except ticker/unsure/method/model_version/confidence/days_to_disclose and generated IDs), plus a per-identical-source occurrence ordinal; prefix `r_`. Preserve duplicate occurrences. Keys sorted, compact JSON, UTF-8. Compute full content hash separately from raw file bytes to detect replacement at the same URI. IDs need deterministic reproduction in Python only; browser never manufactures member IDs.

## Streaming contract

`POST /api/ask/stream` body `{query:string,ticker?:string}`. Plain object only; require string query; trim/cap at existing 500 characters; empty/non-string query or invalid ticker type -> 400 before dependencies or stream headers. Explicit unsupported structured ticker or recognized unsupported scope -> 422 `unsupported_scope`. Malformed JSON ->400; body >16KiB ->413. Missing ticker is valid on member pages.

SSE JSON events in order:

| Event | Payload | Rule |
| --- | --- | --- |
| status | `{stage:'retrieving'}` | First event after input validation |
| context | `Context` | Immediately after retrieval/facts, before model output |
| status | `{stage:'generating'}` | Only when evidence allows an answer |
| delta | `{text:string}` | Zero or more chunks, raw content, cached answer normally one |
| done | `{answer:string,cached:boolean}` | Authoritative final normalized text; successful terminal |
| error | `{code:string,message:string,retryable:boolean}` | Failure terminal; preserve context/partial text |

`Context={query,tickers,data_version,model,facts,trade_summary,results}`; facts/trade_summary/data_version can be null; results are existing retrieved Source rows. `done.answer` replaces accumulated raw chunks after `.replace(/\*\*/g,'').trim()` applied once to full output. No stripping markers or whitespace per delta. Exactly one terminal event on a writable connection; after actual disconnect, clean up without trying to send one.

Use `Content-Type:text/event-stream; charset=utf-8`, `Cache-Control:no-cache, no-transform`, `X-Accel-Buffering:no`; flush headers, never manually set content length or a hop-by-hop Transfer-Encoding header. Heartbeat `: keepalive\n\n` every 10s. Await `drain` when response.write returns false and abort that wait on disconnect. Use premature response `close` (`!writableEnded`), not normal POST request close, for cancellation.

Limits (injectable for tests): overall server request 120s; browser 150s; metadata 5s; embedder 20s; trade fetch 20s; DB connect 5s, statement/query timeout 10s; generation max 90s, upstream read idle 30s; cache operations 5s; single upstream NDJSON line 256KiB; accumulated answer 64KiB UTF-8; Ollama `num_predict=512`. Cloud Run frontend and LLM timeout at least 180s. Stalled backpressure/transport remains bounded by parent deadline. SSE client limits a frame to 1MiB (context includes passages) and answer to 64KiB. Reject bad shapes, invalid/oversized frames, model error and EOF without `done:true`. Include content carried on Ollama's terminal frame. Support chunk splits, CRLF, decoder flush, and a final NDJSON frame without newline.

No evidence (`results.length===0 && !facts`) -> context then `error {code:'no_sources',retryable:false}`; skip model/cache. Facts-only evidence is valid. JSON API returns equivalent context with `answer:null,error` when generation/no-evidence fails; preserve successful existing fields and 200 degraded responses. Retrieval/validation failures retain appropriate non-2xx errors before JSON response.

Scope resolver is bounded, not general named-entity recognition: supported names/tickers match full boundaries case-insensitively; named supported sources override active ticker. Recognize explicit `$SYMBOL` and documented `Tesla`/`TSLA` as unsupported; reject a mixed recognized comparison instead of answering half. Validate structured `ticker`; never treat ordinary capitalized words as stock symbols. Unrecognized names cannot be promised detection: always show resolved source tickers, and instructions require evidence or abstention. Member-page Ask never sends a last-viewed company's ticker or member/date filters.

Cache prompt/model key remains unchanged; initialize schema once lazily per runtime (retry on failure), not per request. Lookup/schema/read failure -> log and generate. Write failure -> log but return completed answer. Cache only complete nonempty generation after terminal model marker and un-aborted request. Check abort before writing; completion already persisted before a later disconnect remains a complete cache record. Concurrent misses may compute twice; no distributed singleflight work in this scope.

## Browser contract

`client/api/http.js`: `getJson(path,{signal}={}) -> Promise<object>`, throws `ApiError(status,code,message,details)`; `safeExternalUrl(value) -> string|null` permits only HTTP(S).

`client/api/stream.js`: `streamAnswer(input,{signal,onEvent}) -> Promise<void>`; parses incremental SSE, checks status/content type/terminal event, caps frames, and treats EOF before done/error as interruption. No automatic retry. `client/hooks/useAnswer.js` owns attempt identity, independent input/question state, reducer transitions, Stop/Retry, and navigation cleanup.

Routes/query: `/members?query=&offset=&version=`; `/members/:id?ticker=&kind=&offset=&version=`; `/companies/:ticker?tab=&offset=&version=`. Reset offset/version on filter changes; preserve query/page with router history. Reject malformed UI query to safe first-page state with a message. On API 409, retain filters, replace URL offset with 0/remove version, announce dataset reset. API version is opaque; never infer a timestamp from it.

Route search/links preserve a return location using internal Router state only after validating it is an internal members/companies path; direct detail visits fall back to `/members`. Never accept an external `returnTo` URL. Member counts display “recorded trades.” No auto-selection on the directory.

Ask states: idle/retrieving/generating/complete/stopped/failed/no_sources. Submitted question, scope, facts and source version are immutable per attempt. Stop keeps partial text/sources and says “Stopped. This answer is incomplete.” Connection failure says “Connection interrupted. Partial answer shown.” Retry starts a replacement; old attempt cannot append. Route change aborts and clears route-local Ask result.

Member Ask is `<details>` below trades titled “Ask about company filings” with visible copy “Answers use available company sources. They are not filtered to this member or these trade filters.” Companies identify selected ticker. Avoid a prominent global Ask hero.

## Dependency and command contract

Registry metadata checked at planning time; lock exact versions at R1 after verifying installation together. Chosen supported runtime: Node 22.22.2+ within major 22 (local observed Node 25 is not the target); CI `node-version:22`, `.nvmrc:22`, Docker `node:22-slim`.

Runtime additions: `react@19.3.1`, `react-dom@19.3.1`, `react-router-dom@7.18.7`. Dev additions: `vite@8.4.0`, `@vitejs/plugin-react@6.3.0`, `vitest@5.1.2`, `jsdom@31.0.1`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`, `@testing-library/user-event@14.6.13`, `@testing-library/jest-dom@8.0.0`, `@playwright/test@1.65.1`. React plugin's compiler/Babel peers are optional; do not enable compiler/RSC. Existing express/pg remain pinned. Do not silently choose different majors if engine/peer resolution fails: reconcile this contract first.

Scripts: `start: node server.js`; `dev: vite --host 127.0.0.1`; `dev:server: node --watch server.js`; `build: vite build`; `test:server: node --test tests/*.test.js`; `test:ui: vitest run`; `test: npm run test:server && npm run test:ui`; `test:e2e: playwright test`. Node tests and UI tests must not discover each other's files. Vitest include `tests/ui/**/*.test.{js,jsx}`; Node runs only `tests/*.test.js`. Vite emits `dist`; public directory keeps only static metadata/OG assets once migration is complete.

Python targeted checks: `uv sync --frozen --extra api --group dev`, then `uv run --no-sync pytest -q tests/test_api.py tests/test_rules.py tests/test_member_index.py tests/test_members.py`. Do not install `--all-extras` or run model training tests to validate member routes.

Official compatibility references consulted: [Vite runtime requirements](https://vite.dev/guide/), [React documentation](https://react.dev/), [Cloud Run request timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout). Exact package versions above came from `npm view`, not assumptions about latest releases.

## P0/P1 foundation handoff

P1 preserves the existing public UI and JSON behavior until P2. `createApp` only
mounts handlers explicitly supplied by its caller; it imports no chat or member
lane modules. A missing optional handler leaves that API route as a JSON 404.
The CLI supplies the transitional `createReportService(runtime).legacyChat`
(`{ask}`) and `.legacyMembers` (`{tickerTrades}`) objects. These extra properties
are compatibility adapters, not the future chat/member factory implementations.
P2 replaces those two injected objects with the completed lane factories.
`staticDir` currently points to absolute `public/`; P2 switches it to `dist/`.
`publicConfig` remains the accepted factory argument, with its HTTP route and SPA
fallback intentionally deferred to P2 as planned.

`Runtime.pool` is a lazy query facade (`query(...args)`), not an eagerly created
`pg.Pool`. Services use `pool.query`; callers release resources with
`runtime.close()`, which is idempotent and prevents reopening. Pool errors log a
safe event without the original exception. The report service and facade retain
all original helper signatures; `buildPrompt` and `answerKey` are also direct,
pure named exports from `server/reports.cjs` and share the same function objects
as the facade exports. Optional `signal` arguments on report/retrieval/facts
methods remain additive; bounded chat transport/cancellation belongs to C1/C2.

Shared fixtures live in `src/frontend-app/tests/fixtures/`; its README records
which content is historical evidence and which is synthetic. The Python raw
prediction fixture is byte-identical to the frontend prediction input. The
member lane derives response IDs/version fields; raw inputs do not pretend those
future response fields have already been generated.

P1 also copies `server/` into the existing frontend Docker image; this minimal
packaging correction is required by extraction. React build/image changes remain
P3 work. No CI, dependencies, lane modules, or deployment behavior are changed.

## P2 integration reconciliation (coordinator, November 29, 2026)

Recorded at integration of `feat/member-data@ca13336`, `feat/robust-streaming-chat@69e55be`,
`feat/capitolgains-react@3071c1c`. Each item is an explicit decision, not a silent divergence.

- **Ticker BFF default limit stays 200**, not 50. The member lane matched the legacy
  `/api/trades/:ticker` handler (`?limit=200`) so non-UI callers keep the same row count. The React
  client always passes `limit=50` explicitly, so paged UI behavior is unchanged. Member and directory
  defaults remain 50.
- **Member proxy keeps its local transport** (`requestPage`) instead of `server/upstream.cjs#requestJson`.
  It needs status-specific mapping (409 with `snapshot_version`, 404/422/503 passthrough) that
  `requestJson` deliberately collapses to `upstream_error`. Both enforce one deadline over auth, fetch
  and body and never forward upstream error text. Consolidation is deferred, not required.
- **Supported companies:** the React picker now matches the server's report/Ask scope
  (`AAPL, AMZN, JPM, MSFT, NVDA`); the lane's `GOOGL` entry was a mismatch. Company pages for tickers
  outside that set (reachable from trade rows) keep trades and hide Ask with an explanation, because
  `/api/ask/stream` correctly returns 422 `unsupported_scope` for them.
- **`/api/ask` empty-question body** now follows the typed contract
  `{error,code:'invalid_input',retryable:false}`; `/api/search` keeps its legacy `{error}` body.
- **Browser retry flag:** pre-stream HTTP errors use the server's `retryable` boolean when present and
  fall back to status class only when absent.
- **`/api/config`** serializes only `{demo_data:boolean}` from the injected `publicConfig`; extra keys are
  dropped. Unknown extensionless HTML page visits receive the app shell with status 404 so React renders
  its "Page not found" view; unknown `/api/*` and missing files (`/assets/*.js`, `*.map`) are JSON 404.
