# Milestone 4: Application Design Document

CapitolGains answers two questions about a public company: what its SEC filings say about it, and which House members have reported trading its stock. Sections 1-7 describe the application as submitted on 2026-11-30; sections 8-11 and the answer guardrails were added on 2026-12-02. The application is a React front end, an Express back end, two FastAPI services, two batch jobs, a vector database, a local LLM, and the training pipeline behind the trade-matcher model.

Everything runs locally with one command (`docker compose up --build`, then http://localhost:3000) and in the cloud on Cloud Run with Cloud SQL (live at https://frontend-app-64dmk7w5la-uc.a.run.app). The same images run in both places; only environment variables differ.

Contents:

1. [UI mockups and user flows](#1-ui-mockups-and-user-flows)
2. [Solution architecture](#2-solution-architecture)
3. [Technical architecture](#3-technical-architecture)
4. [Data flow diagram](#4-data-flow-diagram)
5. [Sequence diagrams](#5-sequence-diagrams)
6. [API contract summary](#6-api-contract-summary)
7. [Code organization](#7-code-organization)
8. [Testing and quality architecture](#8-testing-and-quality-architecture)
9. [Key design decisions and tradeoffs](#9-key-design-decisions-and-tradeoffs)
10. [Security and answer guardrails](#10-security-and-answer-guardrails)
11. [Known limitations and next steps](#11-known-limitations-and-next-steps)

## 1. UI mockups and user flows

### From the MS1 sketch to the React app

The Milestone 1 sketch was a single report page for one ticker: KPI cards, a 5-year trend, year-over-year flags, source links and a table of House trades, with an Ask box on top.

![MS1 mockup](../mockup.png)

The MS2 build of that page, a single static HTML report with the Ask box on top:

![MS2 report page](../evidence/app_report_page.png)

The React app keeps that report as the **Companies** view and adds a **House Members** view, which is now the landing page (`/` redirects to `/members`). Two things changed the layout: the trade-matcher model (MS3) matches every row of every 2025-26 PTR to a ticker, so the app has trade data for far more members and companies than it has 10-K reports for, and the answer is now streamed, so the Ask panel shows sources and computed facts before the model writes anything.

The screenshots below come from the Playwright evidence run in [`docs/evidence/frontend-react/`](../evidence/frontend-react/README.md). They are fixture-backed (synthetic members, a historical NVDA report fixture, a fake Ollama), which is why each one shows a "Demo data" badge. The same server modules and the same built client are used in production with that badge off.

| Screen | Screenshot |
| --- | --- |
| House Members directory (landing page) | ![Members directory](../evidence/frontend-react/desktop-members-directory.png) |
| One member's recent trades | ![Member detail](../evidence/frontend-react/desktop-member-detail.png) |
| Company report with matched trades and Ask | ![Company report](../evidence/frontend-react/desktop-company-report.png) |
| Ask: sources and facts shown before any generated text | ![Sources before answer](../evidence/frontend-react/desktop-ask-sources-before-answer.png) |
| Ask: answer streaming with Stop | ![Streaming](../evidence/frontend-react/desktop-ask-streaming.png) |
| Ask: stopped, partial text kept, Retry offered | ![Stopped](../evidence/frontend-react/desktop-ask-stopped.png) |
| Mobile (375 px) member detail | ![Mobile member](../evidence/frontend-react/mobile-375-member-detail.png) |

More states (interrupted connection, no sources, unknown member, trade service down, snapshot changed mid-pagination, ticker with trades but no report) are in the same folder, and `stream-walkthrough.webm` records the two Ask flows end to end.

### Primary flows

**Browse House members, then one member's recent trades.** The user lands on `/members`, a searchable, paginated list of the filers found in the loaded prediction snapshot (the page says this is not a current House roster). Each card shows the name, state and district, the number of recorded trades and the most recent transaction date. Clicking a name opens `/members/:id`, where the trades are listed newest first with ticker and buy/sell/exchange filters, 50 per page. Uncertain ticker matches and rows read by OCR from scanned forms are marked. A ticker in a row links to that company's page. The URL carries the search, filters, page offset and snapshot version, so back/forward and sharing work.

**Look up a company report.** `/companies/:ticker` shows the report computed by data-processor for one of the five supported tickers (AAPL, AMZN, JPM, MSFT, NVDA): KPI cards, revenue and net-margin trends, year-over-year flags and links to the XBRL facts and the 10-K, plus a Financials tab with the full 5-year table. Below it, "Matched ticker trades" lists every trade the model linked to the ticker, paginated. A ticker reached from a trade row that has no report (for example TSLA) still shows its trades; the report section says the report is unavailable and the Ask panel is hidden with a reason.

**Ask a question and watch the answer stream.** On a company page the user types a question (capped at 500 characters). The panel moves through `retrieving` (status line "Retrieving sources…"), then shows the resolved tickers, the data snapshot, the computed facts and trade summary, and the numbered source passages, then `generating` as the model's text arrives token by token. `[F]` and `[1]`..`[5]` in the answer link to the facts block and the passages. **Stop** aborts the browser fetch, which cancels the model request on the server; the partial text stays with the message "Stopped. This answer is incomplete." and a **Retry** button starts a fresh attempt that replaces the old one. A dropped connection shows "Connection interrupted. Partial answer shown." with Retry. If retrieval finds no passages and no computed facts, the model is not called and the panel shows a no-sources state. On a member page the Ask panel is a collapsed disclosure that states it is not filtered to that member.

Each independently fetched section (directory, member trades, report, ticker trades, answer) has its own loading, error and empty state, so a failed trade request does not hide a valid report.

## 2. Solution architecture

Two batch jobs pull and prepare data; three always-on services hold the vectors, embed text and generate answers; the web app is the only thing the browser talks to; the trade-matcher API serves ticker matches and members' trades; and a training pipeline in the cloud produces the model and predictions that API serves.

```mermaid
flowchart TB
    subgraph sources["Public data sources"]
        SEC[("SEC EDGAR<br/>XBRL facts, 10-K filings")]
        House[("House Clerk<br/>PTR PDFs")]
    end

    subgraph batch["Batch jobs: run once, then exit"]
        DC["data-collector<br/>pull_data.py, pull_ptr_corpus.py"]
        DP["data-processor<br/>preprocess.py, report_data.py"]
    end

    subgraph serving["Serving"]
        DB[("pgvector Postgres<br/>chunks, reports, answers")]
        MD["model-deploy<br/>bge-small embedder, FastAPI"]
        LLM["llm<br/>Gemma 3 1B on Ollama"]
        TM["trade-matcher API<br/>FastAPI, Qwen2.5-0.5B LoRA"]
        WEB["frontend-app<br/>Express + React build"]
    end

    subgraph ml["ML pipeline (cloud only)"]
        VP["Vertex AI Pipelines<br/>6 KFP steps"]
        VT["Vertex AI custom job<br/>train"]
        WB["Weights & Biases<br/>capitolgains-trade-matcher"]
        GCSM[("GCS models bucket<br/>runs, production.json, predictions")]
    end

    User((Browser))

    SEC --> DC
    House --> DC
    DC -->|"data/raw + manifest.json"| DP
    DP -->|"chunk text"| MD
    MD -->|"384-d vectors"| DP
    DP -->|"chunks + vectors, reports"| DB
    User <-->|"HTML, JSON, SSE"| WEB
    WEB -->|"embed question"| MD
    WEB -->|"nearest chunks, report row, answer cache"| DB
    WEB -->|"prompt / streamed tokens"| LLM
    WEB -->|"/members, /trades"| TM
    House -.->|"PTR corpus"| VP
    VP --> VT
    VT --> WB
    VP -->|"adapter, metrics, predictions"| GCSM
    GCSM -->|"MODEL_URI, PREDICTIONS_URI"| TM
```

### Local: seven compose containers

`docker-compose.yml` defines the seven services below. Startup order comes from `depends_on` conditions: data-processor waits for data-collector to finish successfully and for pgvector and model-deploy to be healthy; frontend-app waits for data-processor to finish and llm to be healthy.

| # | Container | Image | Role | Port |
| --- | --- | --- | --- | --- |
| 1 | `data-collector` | `src/data-collector` | Downloads XBRL facts, 10-Ks and PTRs into `data/raw/`, writes `manifest.json` with a snapshot ID, exits | none |
| 2 | `pgvector` | `pgvector/pgvector:0.8.0-pg17` | Postgres with pgvector: `chunks`, `reports`, `answers` tables | internal 5432 |
| 3 | `model-deploy` | `src/model-deploy` | FastAPI embedder (`BAAI/bge-small-en-v1.5`, 384 dimensions) | internal 8000 |
| 4 | `data-processor` | `src/data-processor` | Computes report numbers, extracts and chunks 10-K Items 1/1A/7 and PTR text, embeds, loads pgvector in one transaction, exits | none |
| 5 | `llm` | `src/llm` | Ollama serving `gemma3:1b`, model baked into the image, 4 CPU threads | internal 8080 |
| 6 | `trade-matcher` | `src/trade-matcher` | FastAPI: match rows to tickers, serve members and trades from a prediction snapshot | 8080 |
| 7 | `frontend-app` | `src/frontend-app` | Express serving the React build and the `/api/*` routes | 3000 |

Locally the trade-matcher runs the rule baseline unless `TRADE_MODEL_URI` points at a trained run folder under `./outputs`, and it has no predictions unless `TRADE_PREDICTIONS_URI` is set. The predictions come out of the Vertex pipeline into a private bucket, so by default the local frontend reads members and trades from the deployed API (`TRADE_API_URL`); that makes a fresh clone show real data with no setup. `TRADE_API_URL=http://trade-matcher:8080` keeps everything local.

### Cloud: Cloud Run, Cloud SQL, GCS, Vertex AI, W&B

GCP project `capitolgains-512204`, region `us-central1`. Scripts in [`src/deployment/`](../../src/deployment/README.md); automatic deploys from GitHub Actions.

| Piece | Runs as | Notes |
| --- | --- | --- |
| `frontend-app` | Cloud Run service, public | 1 vCPU / 512 MiB, 0 to 3 instances, 300 s timeout. `USE_GCP_AUTH=1` makes it attach identity tokens when calling private services |
| `model-deploy` | Cloud Run service, private | 1 vCPU / 2 GiB |
| `llm` | Cloud Run service, private | 4 vCPU / 4 GiB, concurrency 4, 300 s timeout |
| `trade-matcher-api` | Cloud Run service, public | 2 vCPU / 4 GiB, concurrency 8, 60 s timeout, `--no-cpu-throttling` so the model finishes loading in the background; env `MODEL_URI` and `PREDICTIONS_URI` point at the models bucket |
| `data-collector`, `data-processor` | Cloud Run jobs | Run by `4_run_pipeline.sh` or the manual deploy workflow; the data bucket is mounted at `/app/data` |
| Vector database | Cloud SQL for PostgreSQL (`db-f1-micro`) with pgvector | Reached through the Cloud SQL connector socket; `DATABASE_URL` comes from Secret Manager |
| Raw data | GCS `capitolgains-512204-data` | `raw/` and `manifest.json`, plus `raw/house/ptr-corpus/` with its `corpus_manifest.json` |
| Models and predictions | GCS `capitolgains-512204-models` | `trade-matcher/runs/<run>/`, `pipeline/<run>/`, `production.json`, `predictions/latest.txt` |
| Training | Vertex AI custom job (`run_vertex.py train`) and Vertex AI Pipelines (`pipeline.py`, 6 steps) | Submitted from a laptop or by pushing `run_request.yaml` |
| Experiment tracking | Weights & Biases project `capitolgains-trade-matcher` | Config, seed, git SHA, dataset version, metrics, adapter artifact |
| Secrets | Secret Manager | `DATABASE_URL`, `SEC_USER_AGENT`, `wandb-api-key` |
| Monitoring | Cloud Logging, log-based metrics, a Cloud Monitoring dashboard, a 5xx alert | See [`docs/ms3/MONITORING.md`](../ms3/MONITORING.md) |
| CI/CD | GitHub Actions `ci.yml`, `deploy.yml`, `ml.yml` | Keyless auth with Workload Identity Federation; images tagged with the commit SHA |

## 3. Technical architecture

### Technologies by layer

| Layer | Technology | Where |
| --- | --- | --- |
| Browser client | React 19, React Router 7, Vite 8 build; plain CSS; no state library (hooks and `useReducer`) | `src/frontend-app/client/` |
| Web server / BFF | Node 22, Express 4, `pg` (node-postgres); CommonJS modules | `src/frontend-app/server.js`, `src/frontend-app/server/*.cjs` |
| Embedding service | Python 3, FastAPI, fastembed (`BAAI/bge-small-en-v1.5`) | `src/model-deploy/app.py` |
| Answer model | Ollama serving Gemma 3 1B, 4-bit, CPU | `src/llm/Dockerfile` |
| Trade-matcher service | FastAPI, Pydantic, PyTorch + PEFT (LoRA on Qwen2.5-0.5B-Instruct), torchao int8 weight-only quantization, Tesseract OCR for scanned PTRs | `src/trade-matcher/trade_matcher/` |
| Data jobs | Python 3, `requests`, `pypdf`, `psycopg`; plain Python for the report numbers | `src/data-collector/`, `src/data-processor/` |
| Database | PostgreSQL 17 with pgvector 0.8 (HNSW cosine index) | compose `pgvector`, Cloud SQL in the cloud |
| Training and pipeline | Kubeflow Pipelines v2 on Vertex AI Pipelines, Vertex AI custom jobs, Weights & Biases | `src/ml-pipeline/pipeline.py`, `run_vertex.py`, `trade_matcher/train.py` |
| Packaging | One Dockerfile per service; `pyproject.toml` + `uv.lock` for every Python service, `package-lock.json` for Node | each `src/<service>/` |
| Deployment | Cloud Run services and jobs, Cloud SQL, GCS, Secret Manager, Artifact Registry; bash scripts; GitHub Actions with WIF | `src/deployment/`, `.github/workflows/` |
| Tests | pytest with coverage (Python), `node --test` (Express), Vitest + Testing Library (React), Playwright (browser flows), bash tests for deploy scripts | see [section 7](#7-code-organization) |

### Design patterns

**Numbers are computed in code; the model only writes prose.** `report_data.py` derives revenue, net income, net margin, operating cash flow and EPS for five fiscal years from XBRL, plus year-over-year flags, in plain Python. For a trade question, `reports.cjs` computes the trade statistics (count, date range, total bracket range, largest bracket and who traded in it, most active members) from the trade-matcher's rows and writes them as the first lines of the answer (`trade_summary`). The prompt hands Gemma the exact numbers as `[F]` and tells it not to calculate new ones, and the page shows the same `[F]` block under the answer so a reader can check the model against the numbers. This came from MS2 experience: a 1B model misplaces dates and ignores numbers in `[F]` for trade questions.

**Deterministic answers, cached by prompt hash.** Generation runs at temperature 0 with a fixed seed, but Ollama still answered the same prompt differently the second time it saw it. So `answer-cache.cjs` stores each complete answer in the `answers` table under a SHA-256 of the model name and the exact prompt (`answerKey` in `reports.cjs`). The prompt contains the chunks, the facts and the question, so new data means a new key. Only complete, non-empty generations are cached, never a partial or aborted one, and cache failures are treated as optional (log and continue), so the database never blocks an answer.

**Uncertain ticker matches are flagged and never shown as fact.** The trade-matcher returns `unsure: true` when the model's confidence is under 0.6 (picked on the validation split) or when it names a ticker that is not in the SEC list; the rule baseline is always unsure except for explicit `(TICKER)` text. The UI marks these rows ("Ticker match uncertain", "Scanned filing") and the trade statistics record how many rows were unsure or came from OCR. OCR rows from scanned forms carry `ocr: true`, leave buy/sell and amount empty rather than guessing, and are never used as training labels.

**Content-hashed, atomically swapped prediction snapshot.** `member_index.py` builds immutable indexes (by member and by ticker) from the batch-prediction JSONL and publishes them as one `PredictionSnapshot` whose `snapshot_version` is `sha256:` of the file bytes. Member IDs are `m_` plus a hash of the normalized name and district, so they identify disclosure groups, not people. Page two of any list must carry the `version` it started from; if the snapshot was replaced in between, the API returns 409 and the client restarts from page one instead of mixing snapshots. Predictions load on their own thread so a slow download never delays `/match`.

**Streaming with client cancellation and bounded resources.** `POST /api/ask/stream` sends Server-Sent Events: `status`, `context`, zero or more `delta`, then exactly one terminal `done` or `error`. The server binds the response's `close` event to an `AbortController` that is passed down to the embedder, database and Ollama calls, so pressing Stop (or navigating away) cancels the model request upstream. `ollama-stream.cjs` parses Ollama's NDJSON incrementally with a fatal UTF-8 decoder, bounds each line (256 KiB) and the total output (64 KiB), requires the `done: true` frame, and awaits the response's `drain` for backpressure. Deadlines: 120 s per request, 90 s for generation, 30 s idle between upstream chunks, 20 s for the embedder and the trade API, 10 s per SQL statement, a 10 s heartbeat comment, and 150 s in the browser. The React hook `useAnswer` tags every event with an attempt ID so a stopped or replaced attempt can never append text.

**Service per container, pinned dependencies.** Each service owns one Dockerfile and its own lockfile (`uv.lock` for Python, `package-lock.json` for Node, an Ollama version argument for `llm`). Services talk only over HTTP or SQL, and the web app is the only thing the browser reaches: Express proxies the trade-matcher (`member-proxy.cjs`) and attaches Google identity tokens server-side when `USE_GCP_AUTH=1`, so private Cloud Run services are never exposed to the browser and no credentials are in the client.

**Validate before streaming, typed errors.** Request bodies are validated (shape, 500-character cap, supported scope) before headers are flushed, so ordinary input errors keep HTTP status codes (400, 413, 422). Every BFF error serializes `{error, code, retryable}`; the member proxy maps upstream statuses (404, 409 with `snapshot_version`, 422, 503) to fixed messages and never forwards upstream text.

**Factories with injected dependencies.** `createRuntime`, `createReportService`, `createChatService`, `createMemberProxy` and `createApp` take their dependencies (pool, `fetchImpl`, `authHeaders`, logger, limits) as arguments and create no resources at import time. Tests inject fake upstreams and a fake Ollama over real HTTP; the production composition is `server.js`.

## 4. Data flow diagram

This extends the README's pipeline diagram with the trade-matcher path (MS3) and the React/Express split (MS4). Numbers match the compose container order.

```mermaid
flowchart LR
    subgraph ingest["Ingestion"]
        SEC[("SEC EDGAR<br/>XBRL + 10-Ks")]
        House[("House Clerk<br/>PTR PDFs")]
    end

    subgraph prep["Preprocessing"]
        dc["1. data-collector<br/>pull_data.py: 5 tickers + manifest.json<br/>pull_ptr_corpus.py: all 2025-26 PTRs"]
        dp["4. data-processor<br/>report_data.py: 5-year numbers, YoY flags (no model)<br/>preprocess.py: 10-K Items 1/1A/7, 80-word chunks"]
        ex["trade-matcher extract + dataset<br/>pypdf text, Tesseract OCR for scans<br/>company-held-out splits"]
    end

    subgraph model["Model / inference"]
        md["3. model-deploy<br/>bge-small embedder"]
        tr["train + promote + batch-predict<br/>Qwen2.5-0.5B LoRA, W&B, Vertex AI"]
        tm["6. trade-matcher API<br/>prediction snapshot (by member, by ticker)"]
        llm["5. llm<br/>Gemma 3 1B (Ollama)"]
    end

    subgraph api["API"]
        db[("2. pgvector<br/>chunks, reports, answers")]
        web["7. frontend-app: Express<br/>/api/report, /api/search, /api/ask, /api/ask/stream<br/>/api/members, /api/trades (proxy)"]
    end

    subgraph ui["Frontend"]
        react["React client<br/>House Members, Companies, Ask"]
    end

    SEC --> dc
    House --> dc
    dc -->|"data/raw/"| dp
    dc -->|"PTR corpus + corpus_manifest.json"| ex
    dp <-->|"chunk text / vectors"| md
    dp -->|"chunks + vectors + data_version,<br/>reports table"| db
    ex -->|"trades.jsonl, dataset/"| tr
    tr -->|"production.json,<br/>predictions/latest"| tm
    web <-->|"question / vector"| md
    web -->|"nearest chunks for the tickers,<br/>report row, answer cache"| db
    web <-->|"prompt / streamed tokens"| llm
    web <-->|"/trades/{ticker}, /members"| tm
    react <-->|"JSON + SSE"| web
```

Data versions travel with the data: data-collector's `manifest.json` snapshot ID is stored on every `chunks` row (`data_version`) and returned with every search and answer; the PTR corpus has its own `corpus_manifest.json` snapshot; the dataset has a `dataset_version` hash recorded in each W&B run; and the trade-matcher reports `predictions_version` (the artifact URI) and `snapshot_version` (content hash) on every page. Reruns skip work whose inputs have not changed (data-collector skips the pull if the manifest exists; data-processor skips embedding if the database already holds the same snapshot and `PROCESSING_VERSION`).

## 5. Sequence diagrams

### Streamed trade question: `POST /api/ask/stream`

Example question: "Who in Congress sold Microsoft stock?" from the MSFT company page. The scope resolver finds MSFT in the question; the trade words make it a trade question, so the trade-matcher is consulted and code writes the statistics.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (useAnswer, stream.js)
    participant E as Express (chat.cjs)
    participant M as model-deploy /embed
    participant P as pgvector
    participant T as trade-matcher /trades/{ticker}
    participant L as llm (Ollama /api/chat)

    B->>E: POST /api/ask/stream {query, ticker: "MSFT"}
    E->>E: validate body, resolve scope to [MSFT] (400/422 before any stream)
    E-->>B: 200 text/event-stream, flush headers
    E-->>B: event status {stage: retrieving}
    E->>M: POST /embed {texts: [query], is_query: true}
    M-->>E: {vectors: [[384 floats]]}
    E->>P: SELECT chunks WHERE ticker = MSFT ORDER BY embedding <=> vector LIMIT 5
    P-->>E: 5 passages with data_version
    E->>P: SELECT report, facts, trades FROM reports WHERE ticker = MSFT
    P-->>E: report row
    E->>T: GET /trades/MSFT?limit=500
    T-->>E: {count, predictions_version, trades: [...]}
    E->>E: tradeStats + tradeSummary (code, not the model)
    E-->>B: event context {tickers, data_version, facts, trade_summary, results}
    E-->>B: event status {stage: generating}
    E->>P: SELECT answer FROM answers WHERE prompt_sha256 = key
    P-->>E: no row (cache miss)
    E->>L: POST /api/chat {model: gemma3:1b, stream: true, temperature 0, seed 215}
    loop each NDJSON line until done: true
        L-->>E: {message: {content: token}}
        E-->>B: event delta {text: token}
    end
    E->>P: INSERT INTO answers (prompt_sha256, model, answer)
    E-->>B: event done {answer, cached: false}

    Note over B,L: Stop pressed mid-generation
    B->>B: AbortController.abort() on the fetch
    B--xE: connection closed
    E->>E: res 'close' aborts the request signal
    E--xL: Ollama fetch aborted, reader cancelled
    E->>E: no done or error written, nothing cached
    B->>B: status "stopped", partial text and sources kept, Retry shown
```

A cache hit skips the Ollama call: the stored answer is sent as one `delta` followed by `done {cached: true}`. If the trade-matcher is down or has no predictions loaded, the question falls back to the MS2 trade list in the `reports` row. If retrieval finds no passages and there are no facts, the server sends `context` and then `error {code: no_sources, retryable: false}` without calling the model.

### Member trades: `GET /api/members/:id/trades`

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (MemberDetail, members.js)
    participant X as Express (member-proxy.cjs)
    participant G as GCE metadata server
    participant T as trade-matcher (api.py, member_index.py)

    B->>X: GET /api/members/m_<64 hex>/trades?kind=sell&offset=50&version=sha256:<64 hex>
    X->>X: validate id, limit (1-500), offset, version (required when offset > 0), ticker, kind
    alt invalid parameter
        X-->>B: 422 {error, code: invalid_params, retryable: false}
    end
    opt USE_GCP_AUTH=1 (Cloud Run only)
        X->>G: identity token for the trade API audience
        G-->>X: Bearer token
    end
    X->>T: GET {TRADE_API_URL}/members/m_<id>/trades?kind=sell&limit=50&offset=50&version=sha256:<hash>
    T->>T: ready_snapshot: 503 if no prediction snapshot loaded
    T->>T: compare version with snapshot_version: 409 if it changed
    T->>T: 404 if the member is not in this snapshot
    T->>T: member_trade_page: filter by kind, sort newest first, slice page
    T-->>X: 200 {member, trades, total, returned, has_more, limit, offset, predictions_version, snapshot_version}
    X-->>B: 200 same body (20 s deadline over auth, fetch and body)
    B->>B: render table, "N recorded trades found", Snapshot line, pagination

    Note over B,T: snapshot replaced between pages
    T-->>X: 409 {detail, snapshot_version: new}
    X-->>B: 409 {error, code: snapshot_conflict, retryable: true, snapshot_version}
    B->>B: keep filters, reset offset to 0, drop version, show notice
```

The proxy only forwards fixed messages for each status (401, 403, 404, 409, 422, 429, 502, 503, 504) and never upstream text. If the browser closes the connection first, the proxy aborts the upstream fetch and sends nothing.

## 6. API contract summary

Full request and response schemas, with curl examples, are in [`docs/ms3/API.md`](../ms3/API.md) for the trade-matcher and in [`src/frontend-app/README.md`](../../src/frontend-app/README.md) for the web app. The trade-matcher's interactive OpenAPI docs are served at `/docs` (locally http://localhost:8080/docs, in the cloud `https://trade-matcher-api-64dmk7w5la-uc.a.run.app/docs`). Every route below was checked against `src/frontend-app/server/app.cjs`, `member-proxy.cjs` and `src/trade-matcher/trade_matcher/api.py` on `main`.

### Express (`frontend-app`, port 3000)

All error bodies from the new routes are `{error, code, retryable}`. `/api/search` keeps its legacy `{error}` body.

| Method and path | Request | Response | Errors |
| --- | --- | --- | --- |
| `GET /health` | none | `{status: "ok"}` | |
| `GET /api/health` | none | `{status: "ok" \| "degraded", version, revision, upstreams{database, embedder, llm, trade_api: {ok, ms}}, checked_at}`. Probes run in parallel with a 4 s timeout each and are cached for 15 s | Always 200 while Express is up, so the post-deploy smoke test can read it |
| `GET /api/openapi.json` | none | The Express API description, parsed from `openapi.yaml` (the contract tests validate responses against it) | |
| `GET /api/config` | none | `{demo_data: boolean}` (always `false` in production) | |
| `GET /api/report/:ticker` | path ticker | The report computed by data-processor: `company`, `fiscal_year`, `kpis[]`, `series{}`, `labels{}`, `flags[]`, `sources{xbrl, ten_k}`, `data_version` | 404 `{error, tickers[]}` for a ticker outside the five; 404 if data-processor has not loaded the row; 500 |
| `POST /api/search` | `{query, ticker?}` | `{query, tickers[], data_version, results[]}` where each result has `doc_type, ticker, source, source_url, section, content, data_version, similarity` | 400 empty query; 500 |
| `POST /api/ask` | `{query, ticker?}` (query trimmed to 500 chars) | `{query, tickers[], data_version, model, facts, trade_summary, results[], answer, cached}`; on generation failure the same context with `answer: null, error, code, retryable` | 400 `invalid_input`; 422 `unsupported_scope`; 502/504 before context |
| `POST /api/ask/stream` | `{query, ticker?}` | `text/event-stream`: `status {stage}`, `context {query, tickers, data_version, model, facts, trade_summary, results}`, `delta {text}`*, then `done {answer, cached}` or `error {code, message, retryable}`; `: keepalive` comments every 10 s | 400 `invalid_input`, 413 `body_too_large`, 422 `unsupported_scope` before the stream starts |
| `GET /api/members` | query `query` (≤100 chars), `limit` 1-100 (default 50), `offset`, `version` (required if offset > 0) | Proxied: `{members[{id, name, state_district, trade_count, latest_trade_date}], total, returned, has_more, limit, offset, predictions_version, snapshot_version}` | 422 `invalid_params`; 409 `snapshot_conflict` (+`snapshot_version`); 503 `unavailable`; 502, 504 |
| `GET /api/members/:id/trades` | path `m_<64 hex>`; query `ticker`, `kind` (`buy`/`sell`/`exchange`), `limit` 1-500 (default 50), `offset`, `version` | Proxied: `{member{id, name, state_district}, trades[], total, returned, has_more, limit, offset, predictions_version, snapshot_version}`; each trade has `row_id, member_id, ticker, member, state_district, asset_text, txn_type, trade_date, notification_date, amount_range, owner, filing_url, unsure, ocr` plus the original prediction fields | 422 malformed id or params; 404 `not_found` (member not in snapshot); 409; 503 |
| `GET /api/trades/:ticker` | path ticker; query `limit` 1-500 (default 200), `include_unsure`, `offset`, `version` | Proxied `/trades/{ticker}` page: `{ticker, count, total, returned, has_more, limit, offset, predictions_version, snapshot_version, trades[]}` | 422; 409; 503 when the API has no snapshot (`snapshot_version: null`); 502, 504 |
| `GET /api/activity` | query `member_id` or `ticker` (not both), `version` | Proxied `/activity`: monthly buy/sell counts, top tickers and latest trades for everyone, one member or one ticker (the activity charts) | 422; 409; 503 |
| any other `/api/*` | | 404 `{error, code: not_found}` | |
| `GET /`, `/members`, `/members/:id`, `/companies`, `/companies/:ticker` | | `dist/index.html` (React app); hashed `/assets/*` are immutable | Unknown extensionless pages get the app shell with status 404; missing files are JSON 404 |

### trade-matcher (`FastAPI`, port 8080)

| Method and path | Request | Response | Errors |
| --- | --- | --- | --- |
| `GET /health` | none | `{status: "starting" \| "loading" \| "ok" \| "degraded" \| "error", backend: "finetuned" \| "rules" \| null, model_version, predictions_tickers, predictions_ready, snapshot_version, error}` | |
| `GET /model` | none | `{backend, model_version, ...serving.json and metrics.json}` (base model, W&B run, dataset version, git SHA, quantization, test metrics) | 503 while starting |
| `POST /match` | `{asset_text: 1-300 chars, asset_type_code?: two chars}` | `{ticker, asset_type, unsure, method: "explicit" \| "rules" \| "model", model_version, confidence?, score?}` | 422 validation; 503 while starting |
| `POST /match/batch` | `{items: [MatchRequest × 1-100]}` | `[Match, ...]` | 422; 503 |
| `GET /members` | `query` (≤100), `limit` 1-100 (50), `offset`, `version` (`sha256:<64 hex>`, required if offset > 0) | Directory page as above | 422 unknown or duplicate query params; 409 `{detail, snapshot_version}`; 503 `prediction snapshot unavailable` |
| `GET /members/{member_id}/trades` | path `m_<64 hex>`; `ticker`, `kind`, `limit` 1-500 (50), `offset`, `version` | Member trade page as above | 422 invalid id, ticker or kind; 409; 404 `member unavailable in this snapshot`; 503 |
| `GET /activity` | `member_id` or `ticker` (not both), `version` | Monthly buy/sell/unclear counts, top tickers, latest trades | 422; 409; 503 |
| `GET /trades/{ticker}` | path ticker (any case); `limit` 1-500 (50), `include_unsure` (true), `offset`, `version` | Ticker trade page as above, newest first. With no snapshot loaded, 200 with `count: 0` and `predictions_version: null`, `snapshot_version: null` (the Express proxy turns this into 503) | 422; 409 |

Internal services used by Express and data-processor but not by the browser: `model-deploy` exposes `GET /health` and `POST /embed {texts[], is_query}` returning `{vectors[][]}`; `llm` is a stock Ollama server (`POST /api/chat` with `stream: true`).

## 7. Code organization

```
src/
├── frontend-app/                 Web app (Node 22). One image: Vite build + Express.
│   ├── client/                   React 19 browser code (ESM)
│   │   ├── App.jsx, main.jsx     Routes: /members, /members/:id, /companies/:ticker
│   │   ├── api/                  http.js (getJson, ApiError), members.js, stream.js (SSE parser)
│   │   ├── hooks/                useAnswer.js (Ask state machine), usePageQuery.js, useResource.js, useDocumentTitle.js
│   │   ├── components/           AsyncState, Pagination, SourceLink, TradesTable, TradeViz, TrendChart
│   │   ├── features/
│   │   │   ├── activity/         ActivityPanel (buy/sell charts)
│   │   │   ├── members/          MemberDirectory, MemberDetail, MemberFilters
│   │   │   ├── companies/        CompanyPage, ReportOverview, FinancialsTable
│   │   │   └── ask/              AskPanel, AnswerResult, SourcePassages
│   │   └── styles.css
│   ├── server.js                 Production composition of the modules below
│   ├── server/                   Express back end (CommonJS)
│   │   ├── app.cjs               Route table, static dist, SPA fallback, error handler
│   │   ├── runtime.cjs           Config, lazy pg pool, Cloud Run identity tokens
│   │   ├── reports.cjs           Report, retrieval (embed + pgvector), facts, trade statistics, prompt
│   │   ├── chat.cjs              /api/ask and /api/ask/stream: scope, deadlines, SSE
│   │   ├── ollama-stream.cjs     Incremental NDJSON reader for Ollama
│   │   ├── answer-cache.cjs      answers table keyed by prompt hash
│   │   ├── member-proxy.cjs      /api/members, /api/members/:id/trades, /api/trades/:ticker
│   │   ├── upstream.cjs          serviceError, withDeadline, abortable, requestJson
│   │   ├── guardrails.cjs        Prompt-injection neutralizing, citation and advice checks on answers
│   │   ├── health.cjs            /api/health: probes database, embedder, LLM, trade API
│   │   ├── openapi.cjs           Serves openapi.yaml as /api/openapi.json
│   │   └── rate-limit.cjs        Per-client limit on the Ask routes (429 + Retry-After)
│   ├── shared/companies.mjs      The five supported tickers, used by client and server
│   ├── openapi.yaml              Express API contract
│   ├── tests/                    node --test: app, chat, chat-routes, chat-stream, member-proxy, server, upstream,
│   │   │                         health, rate-limit, contract, properties, quality
│   │   ├── integration/          routes.test.js: HTTP tests against the seeded stack
│   │   ├── e2e/                  system.spec.js: Playwright against the seeded stack
│   │   ├── fixtures/             report.json (historical NVDA), predictions.jsonl, seed.sql, downstream.js
│   │   └── ui/                   Vitest + Testing Library: app, ask, members, fixes, http, stream
│   ├── e2e/                      Playwright against the fixture server: flows, stream, a11y, responsive;
│   │                             acceptance/ (six user stories); fixture-server.cjs, capture-evidence.mjs
│   ├── scripts/                  image-smoke.sh (built image, CI), live-smoke.sh (deployed site, after deploy)
│   ├── Dockerfile, package.json, package-lock.json, vite.config.mjs, vitest.config.mjs, playwright.config.mjs
│   └── README.md
├── trade-matcher/                Data science + FastAPI service (Python, uv)
│   ├── trade_matcher/
│   │   ├── api.py                Routes: /health, /model, /match, /match/batch, /members, /members/{id}/trades, /trades/{ticker}
│   │   ├── member_index.py       PredictionSnapshot, member IDs, directory and trade pages
│   │   ├── extract.py            PTR PDF text and OCR -> trade rows
│   │   ├── dataset.py            Labels, company-held-out splits, SEC shortlist, dataset version
│   │   ├── rules.py              Rule baseline (SEC fuzzy match)
│   │   ├── prompt.py, model.py   Prompt format; load, LoRA, int8 quantization
│   │   ├── train.py              LoRA fine-tuning with W&B logging and checkpoints
│   │   ├── evaluate.py           F1, coverage, retrieval vs selection breakdown
│   │   ├── predict.py            TradeMatcher: explicit -> model -> rules
│   │   ├── storage.py, schema.py, logging_setup.py
│   ├── cli.py                    extract | dataset | baseline | train | promote | predict | serve
│   ├── configs/                  qwen05b_lora.yaml, smoke.yaml
│   ├── monitoring/               dashboard.json, alert_5xx.json
│   ├── tests/                    pytest by marker (unit, integration, smoke, quality, property, acceptance):
│   │                             test_api, test_acceptance, test_quality, test_properties, test_smoke, test_cloud_paths,
│   │                             test_model_train, ...; fixtures/ (golden_set.jsonl, openapi_contract.json, ...)
│   ├── smoke_test.sh, Dockerfile, pyproject.toml, uv.lock, README.md
├── ml-pipeline/                  Vertex AI (Python, uv)
│   ├── pipeline.py               KFP v2: pull-ptr-corpus -> extract-trades -> build-dataset -> train -> promote -> batch-predict
│   ├── run_vertex.py             Submit a training job or the pipeline
│   ├── run_request.yaml          Push-to-run request read by ml.yml
│   └── tests/test_pipeline.py
├── data-collector/               pull_data.py (5 tickers + manifest), pull_ptr_corpus.py (all PTRs), make_data_doc.py
│   └── tests/                    test_pull_data.py, test_pull_ptr_corpus.py
├── data-processor/               preprocess.py (extract, chunk, embed, load), report_data.py (numbers, flags, trades)
│   └── tests/                    test_preprocess.py, test_report_data.py
├── model-deploy/                 app.py: FastAPI embedder; tests/ (app factory, no weights loaded)
├── llm/                          Dockerfile: Ollama + gemma3:1b baked in (no code)
└── deployment/                   1_setup_gcp.sh .. 7_deploy_frontend_upgrade.sh, config.sh, teardown.sh
    └── tests/test_selective_deploy.sh

docs/
├── ms4/DESIGN.md                 This document
├── ms3/                          README.md (MS3 write-up), API.md, MONITORING.md, evidence/
├── evidence/                     MS2 screenshots and logs; frontend-react/ (MS4 React screenshots, video, SSE trace)
├── superpowers/plans/            2026-11-29 design, contracts and implementation plans for the React/streaming/member work
├── frontend-member-streaming-design.md, frontend-design-review.md
├── DATA.md, RAG_EXAMPLE.md, MILESTONE2_HANDOFF.md, mockup.png
└── slides/

scripts/run_tests.sh              Runs every service's tests (used by hand; CI runs the same per service)
scripts/run_system_tests.sh       Seeded stack (docker-compose.ci.yml) + HTTP and Playwright system tests
justfile                          One command per check: just lint, just typecheck, just test-unit, ...
docker-compose.yml                The seven local containers
.github/workflows/                ci.yml (tests, builds, image smoke), deploy.yml (merge to main -> Cloud Run), ml.yml (API deploy + Vertex runs)
```

**Separation of concerns.** The browser code (`client/`) only speaks to same-origin `/api/*`. The back end (`server/`) owns retrieval, prompt construction, trade statistics, caching, streaming and the proxy to the trade-matcher, and is the only place credentials or private service URLs appear. The data science code (`trade-matcher/trade_matcher/`, `ml-pipeline/`) is independent of the web app: the same container runs extraction, dataset building, training, evaluation, promotion, batch prediction and the API, and the web app consumes only its HTTP interface. `data-collector` and `data-processor` are one-shot jobs with no runtime coupling to the web app beyond the database tables they write.

**Where tests live.** Each service keeps its tests in its own `tests/` folder, and CI runs them per service on every pull request. pytest covers all five Python services. In `frontend-app`, `node --test` covers the Express modules, Vitest the React components, and Playwright the browser flows. The deploy scripts are tested with a fake `gcloud`. Section 8 explains how the suites fit together.

## 8. Testing and quality architecture

The test suite is built around the failures that would hurt a reader most:

- A wrong number in a report. Numbers come from code, so they are unit- and property-tested, and quality tests check every report row, chunk and trade the processor produces.
- A confident wrong ticker. A trade attributed to the wrong company is the worst error the app can make, so a hand-labelled golden set gates the matcher.
- A weaker model reaching production. The promotion gate is tested against every case it decides, including an unreadable production pointer.
- The LLM giving advice or following instructions hidden in a filing. Acceptance tests run a deliberately unsafe fake model through the real server.
- A deploy that breaks the live site. A smoke test runs against the live URL after every deploy and rolls back on failure.

The suites that cover these: unit, integration, system (Playwright), smoke, acceptance, property-based (Hypothesis, fast-check), data and model quality, OpenAPI contract and accessibility (axe) tests, plus mypy, ESLint and dependency audits (`pip-audit`, `npm audit`). Writing them found eight real bugs, listed in [`docs/TESTING.md`](../TESTING.md#bugs-these-tests-found). Each kind of test is selectable on its own (pytest markers with `--strict-markers`, Playwright projects, `just` recipes), and CI prints counts per kind. Counts, coverage and commands are in [`docs/TESTING.md`](../TESTING.md).

```mermaid
flowchart TB
    subgraph commit["Every commit (pre-commit hook, also CI lint job)"]
        pc["whitespace, EOF, merge markers, YAML/JSON/TOML, private keys, .env files,<br/>ruff lint + format, validate-pyproject, uv.lock matches pyproject"]
    end
    subgraph ci["Every push to milestone4 / PR to main (ci.yml)"]
        u["unit<br/>pytest x5, node --test, Vitest"]
        p["property<br/>Hypothesis, fast-check"]
        q["quality<br/>data checks, golden-set thresholds,<br/>promotion gate, RAG citation checks"]
        i["integration<br/>FastAPI TestClient, Express + fakes,<br/>seeded Postgres over HTTP"]
        sm["smoke<br/>5-step training, KFP compile,<br/>app boot, image boot"]
        sy["system<br/>Playwright on the seeded stack"]
        a["acceptance<br/>user stories + guardrails in Chromium,<br/>trade-matcher API stories, OpenAPI contracts"]
        t["mypy x5, ESLint"]
        sec["pip-audit x5, npm audit"]
        cov["coverage gates: Python 70%, Express 50%, React 60%"]
    end
    subgraph cd["Every merge to main (deploy.yml)"]
        d["same CI, then Cloud Build + Cloud Run"] --> ls["post-deploy smoke on the live URL"]
        ls -->|fails| rb["traffic back to the previous revision"]
    end
    commit --> ci --> cd
```

**What "acceptance" means here.** A user story with a promised outcome, checked end to end, for example: *a voter opens a member and sees every trade with a filing link*; *a user asks who sold MSFT and gets computed facts first, then a streamed answer whose every citation opens a real passage*; *an advice-seeking or prompt-injection question gets a sourced, non-advice answer*. These run in Chromium against the fixture server (`e2e/acceptance/`) and as FastAPI stories in `src/trade-matcher/tests/test_acceptance.py`.

**ML-specific tests.** The real model is 2 GB and CI has no GPU, so most model tests split "does the code run" from "is the model good":

- Code paths run on a tiny randomly initialized Qwen2 fixture. Masking, packing, generation and int8 quantization are tested in seconds with no download.
- `configs/smoke.yaml` trains 5 steps end to end (data, train, eval, save). A broken training script fails here, in CI, instead of 30 minutes into a paid Vertex job.
- Quality is gated on a 45-row hand-labelled golden set. The rule baseline scores F1 0.94 on it; the gate is 0.90, so it catches a real regression without failing on one changed row. Bonds, funds and Treasuries must never get a confident ticker.
- The served model is checked by an opt-in `realweights` test (it needs the weights): sure-accuracy >= 0.95 and F1 >= 0.80, just under the 0.977 and 0.84 measured in MS3.
- The promotion gate moves `production.json` only when a candidate is at least as good as the served model. If it can't read the served model's metrics, it refuses to promote.

## 9. Key design decisions and tradeoffs

| Decision | Why | Cost we accepted |
| --- | --- | --- |
| Numbers come from code, prose from the model | The 1B model dropped trades and mixed up years when given lists; XBRL numbers and trade statistics are exact in Python/JS | Answers read more templated; comparisons across companies still need a code path |
| React client instead of the MS2 static page | The static page was one file with manual DOM updates. Member browsing, URL-backed filters, paging and streaming with Stop/Retry need component state and a router | A build step (Vite), and a client bundle to test |
| Server-sent events, not WebSockets | One-way stream over plain HTTP; works through Cloud Run and proxies; Stop is `AbortController` on the `fetch`, with no protocol of its own | No client-to-server messages mid-stream (not needed) |
| Express as a backend-for-frontend | The MS2 web server was already Express, and keeping it means one container serves the React build, the API and the stream. The browser talks to one origin; private service URLs and identity tokens stay server-side | One more hop per request |
| Answers cached by prompt hash | Temperature 0 alone was not deterministic; the same question with the same passages must give the same answer for demos and tests | No eviction: new data or a new model changes the key instead of invalidating rows. The table grows with distinct questions, which is small at this scale |
| Small local models (bge-small, Gemma 3 1B, Qwen2.5-0.5B + LoRA) | No API keys, runs on CPU, cheap on Cloud Run, reproducible | Short answers that sometimes misplace dates or cite the wrong passage (see the README) |
| Fine-tuned trade-matcher with a retrieval shortlist | The rule baseline has higher F1 (0.871 vs 0.840) but states only 36% of matches as sure; the model states 91% as sure at the same ~97.5% accuracy, so far fewer rows show "(?)". Without the 5-candidate SEC shortlist the model reached only 0.28 F1 | Lower overall F1 and more wrong tickers than the baseline; 89% of its errors are rows whose ticker was never on the shortlist |
| Uncertain matches flagged, not hidden | A wrong ticker is the worst error for a voter or journalist; "(?)" shows the row but marks the ticker as unconfirmed | The UI has more visual noise |
| Content-hashed prediction snapshot + 409 | Paging must never mix two prediction files after a retrain | A reset to page 1 when the snapshot changes |
| Fixtures instead of real services in CI | Hermetic tests run on a hosted runner with no SEC, GCP, W&B or model weights, and are deterministic | Ranking quality and real-model quality are checked separately (golden set, `realweights`, MS3 eval) |
| Cloud Run before Kubernetes | Scale to zero keeps the services inside Cloud Run's free tier; the only fixed cost is Cloud SQL at about $8-10/month ([`src/deployment/README.md`](../../src/deployment/README.md)) | Cold starts: the first answer after idle waits for Gemma to load |

## 10. Security and answer guardrails

- **Input validation at the edge.** Express validates every parameter (ticker format, member id `m_<64 hex>`, `sha256:` snapshot versions, limits, offsets, question length) and returns typed JSON errors `{error, code, retryable}`; the trade-matcher validates again (422). Property-based tests feed arbitrary input to these validators and assert they never throw or return a 500.
- **SQL.** Every query is parameterized (`pg` placeholders); no string-built SQL.
- **Prompt injection.** Retrieved passages and the question are data, not instructions: instruction-like phrases are neutralized before the prompt is built, and the system rules at the top of every prompt say so (`server/guardrails.cjs`).
- **Answer guardrails.** After generation, citations that point to passages that don't exist are removed, sentences supported only by such citations are dropped, sentences telling the reader to trade are dropped, and advice-seeking questions get a fixed "not investment advice" note. The stored answer stays raw, so the rules can change without purging the cache.
- **Abuse limits.** Question size and stream duration are bounded; the Ask routes are rate-limited per client (429 with `Retry-After`).
- **Secrets.** None in the repo: pre-commit blocks private keys and `.env` files; deploys use Workload Identity Federation (no service-account keys); private Cloud Run services (`llm`, `model-deploy`) need an identity token that only Express holds; the W&B key lives in Secret Manager.
- **Supply chain.** Lockfiles everywhere (`uv.lock`, `package-lock.json`), GitHub Actions pinned to commit SHAs, `pip-audit` and `npm audit` in CI, test-only packages kept out of production images (`uv sync --no-dev`, `npm ci --omit=dev`).

## 11. Known limitations and next steps

| Limitation | Next step |
| --- | --- |
| Citations are checked for existence, not for whether the passage supports the sentence | NLI or LLM-as-judge faithfulness check on a labelled question set |
| CI's fake embedder returns a constant vector, so retrieval *ranking* isn't tested in CI | Nightly golden-query retrieval test with the real embedder |
| `trade-matcher-api` is deployed `--allow-unauthenticated` (it repeats Express's validation and serves public disclosures) | Make it private like `llm`; Express already sends identity tokens |
| Workload Identity trusts the repository, not only `main`; the `production` environment reviewer is the guard | Add `assertion.ref == 'refs/heads/main'` to the provider condition |
| Member ids hash name + district, so name variants split one person | Entity resolution against the House roster |
| Five tickers in the RAG pipeline | Entity detection from the SEC company list, and a corpus build for more tickers |
| Every merge rebuilds every image, including the 4 GB `llm` image | Path-filtered builds (selective release already exists in `7_deploy_frontend_upgrade.sh`) |
