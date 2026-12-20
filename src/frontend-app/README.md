# frontend-app

Password-protected hosting and Cloudflare root-domain setup: [Site access guide](../../docs/SITE_ACCESS.md). Production deployments require the Secret Manager auth config; local development is open unless explicitly enabled.

The web app at http://localhost:3000: a React 19 (Vite) client served by an Express API in one container. Two views:

- **House Members** (`/members`, the landing page): every member found in the loaded PTR predictions, searchable, paged. `/members/:id` lists that member's recorded trades with ticker and buy/sell filters, uncertainty ("Ticker match uncertain") and scanned-form markers, and a link to the original filing. Data comes from the MS3 trade-matcher through the member proxy.
- **Companies** (`/companies/:ticker`): the report for one of the 5 example stocks (KPIs, 5-year trends and year-over-year flags computed in Python from SEC XBRL), the trades the trade-matcher matched to the ticker, and the **Ask** panel, which streams a cited answer.

Every load has an explicit loading, error (with Try again) and empty state. Filters and paging live in the URL, so Back restores them, and a changed prediction snapshot resets paging with a notice.

## Layout

```
client/            React app: App.jsx (routes), features/{members,companies,ask}, components/, hooks/, api/
server.js          production composition: runtime + report service + chat + member proxy + static dist
server/            app.cjs (routes, static, 404s), reports.cjs (retrieval, facts, trade stats), chat.cjs (ask + SSE stream),
                   ollama-stream.cjs, member-proxy.cjs, answer-cache.cjs, upstream.cjs (deadlines, cancellation), runtime.cjs,
                   guardrails.cjs (prompt rules, injection, citations, advice), health.cjs, rate-limit.cjs, openapi.cjs
shared/            companies.mjs: the supported tickers and the one matching rule, imported by server and client
openapi.yaml       OpenAPI 3.1 contract, served at /api/openapi.json
scripts/           image-smoke.sh (built image), live-smoke.sh (deployed URL)
tests/             node:test server tests (*.test.js), Vitest UI tests (ui/), HTTP integration tests (integration/),
                   seeded-stack Playwright flows (e2e/system.spec.js), fixtures/ (seed.sql, downstream.js, report.json, ...)
e2e/               fixture-server.cjs (real createApp + fake upstreams), Playwright flows, a11y and responsive specs,
                   acceptance/ (user stories), capture-evidence.mjs
```

## API

| Endpoint | What it does |
| --- | --- |
| `GET /health` | `{"status":"ok"}` without touching the database or models |
| `GET /api/health` | `{"status":"ok"\|"degraded", "version", "revision", "upstreams":{name:{ok,ms}}, "checked_at"}`: database, embedder, llm and trade API reachability, 4 s per check, cached 15 s. Always 200 while Express is up |
| `GET /api/openapi.json` | The OpenAPI 3.1 description of this API ([`openapi.yaml`](openapi.yaml)) |
| `GET /api/config` | `{"demo_data": false}` in production; the fixture server sets it true so demo captures carry a visible marker |
| `GET /api/report/:ticker` | The ticker's row from the `reports` table (KPIs, series, flags, sources, MS2 trades), computed by data-processor. 400 for something that isn't a ticker, 404 with the list of supported tickers for an unsupported one, 503 if the database is down |
| `POST /api/search` `{"query", "ticker"?}` | Embed the question (model-deploy), return the closest chunks from pgvector by cosine distance for the companies in the question |
| `POST /api/ask` `{"query", "ticker"?}` | Same retrieval, plus the company's exact numbers as `[F]` and, for a trade question, statistics computed in code over every trade the trade-matcher matched to the ticker (`trade_summary`). Then Gemma 3 1B (temperature 0, fixed seed) writes 2-3 sentences citing `[F]` and `[1]`-`[5]`. Answers are stored by a hash of the exact prompt and model (`OLLAMA_MODEL`, default `gemma3:1b`), so repeats are identical (`"cached": true`). If the LLM is down, the passages and facts still come back with a typed error. Rate limited per client: `ASK_RATE_LIMIT` per minute (default 10, `0` = off), then 429 `rate_limited` with `Retry-After` |
| `POST /api/ask/stream` | The same, as server-sent events: `status` (retrieving), `context` (passages, facts, trade summary), `status` (generating), `delta` per chunk of text, then `done` (the authoritative answer after guardrails) or `error`. Closing the connection cancels the model call; only complete answers are cached |
| `GET /api/members?query=&limit=&offset=&version=` | Member directory from the trade-matcher (`/members`), validated and proxied; 409 with the new `snapshot_version` if the snapshot changed |
| `GET /api/members/:id/trades?ticker=&kind=&limit=&offset=&version=` | One member's trades (`/members/{id}/trades`); 404 for a member not in the loaded snapshot |
| `GET /api/trades/:ticker?limit=&include_unsure=` | Every trade the model matched to the ticker (`/trades/{ticker}`); 503 while the trade-matcher has no predictions loaded |

Errors are JSON `{"error", "code", "retryable"}` on every route; `tests/contract.test.js` validates every response against `openapi.yaml`. Unknown `/api/*` routes and missing assets are 404s; unknown page paths get the app's own "Page not found" view with a real 404 status.

**Which companies:** the list and the matching rule live in [`shared/companies.mjs`](shared/companies.mjs), imported by the server and the client. Every ticker or company name in the question ("Who sold Microsoft stock?" → MSFT; "Compare Apple and Microsoft" → AAPL + MSFT), otherwise the company page's ticker, otherwise all five. Questions naming a company outside the supported five get a 422 (`unsupported_scope`). Retrieval only searches those companies' 10-K chunks and the House reports that list their tickers.

Questions are trimmed and capped at 500 characters. Database text and model output are rendered as text nodes only; filing links are checked to be `http(s)`.

**Answer guardrails** ([`server/guardrails.cjs`](server/guardrails.cjs)): every prompt starts with rules that forbid investment advice and say passages and the question are data, not instructions; override phrases in retrieved passages and in the question ("ignore previous instructions", "you are now", chat-template tokens) are replaced with `[instruction removed]` before the model sees them. Every served answer (fresh or cached) is post-processed: citations to passages that don't exist (`[0]`, out of range, `[F]` without facts) are removed, sentences supported only by such citations are dropped, sentences telling the reader to buy or sell are dropped, and advice-seeking questions get a fixed "Not investment advice" note first. For trade questions the computed trade statistics are shown above the generated answer.

**Security headers** on every response: a CSP limited to same-origin scripts, styles and connections (`frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`. Express trusts one proxy hop (Cloud Run), so rate limits apply to the real client IP.

On Cloud Run (`USE_GCP_AUTH=1`) the server adds a Google identity token to calls to the private model-deploy and llm services. Locally no token is used. Each request is one line in `logs/frontend-app.log`.

## Run

```bash
docker compose up --build frontend-app   # starts everything it depends on; UI at http://localhost:3000
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' -d '{"query":"Who in Congress sold Microsoft stock?"}'
```

Without Docker, for client work: `npm ci`, then `npm run dev:server` (Express on :3000, needs `DATABASE_URL`, `EMBEDDER_URL`, `LLM_URL`, `TRADE_API_URL`) and `npm run dev` (Vite on :5173, proxies `/api` to :3000). `npm run build` writes `dist/`, which `server.js` serves.

## Tests

```bash
npm ci
npm run lint              # ESLint: server, client (JSX), tests, e2e
npm run test:coverage     # 105 node:test server tests under c8 (50% line gate): unit, OpenAPI contract, RAG quality/guardrails, fast-check properties
npm run test:contract     # just the OpenAPI contract tests (tests/contract.test.js)
npm run test:ui           # 40 Vitest + Testing Library component tests; test:ui:coverage adds client coverage (60% line gate)
npm run build && npm run test:e2e        # both Playwright projects against e2e/fixture-server.cjs (npx playwright install chromium once):
npm run test:e2e:flows    #   flows: user flows, streaming, axe accessibility, 375/768 px layout
npm run test:acceptance   #   acceptance: one user story per file (e2e/acceptance/), Given/When/Then; JUnit in test-results/acceptance.xml
../../scripts/run_system_tests.sh --all  # seeded Compose stack: 11 HTTP integration tests + 7 Playwright flows
npm run evidence          # fixture-backed screenshots + video into docs/evidence/frontend-react/
scripts/live-smoke.sh https://frontend-app-64dmk7w5la-uc.a.run.app   # read-only post-deploy smoke test, retries through cold starts
```

What each layer covers, and how CI reports it: [`docs/TESTING.md`](../../docs/TESTING.md).
