# CapitolGains: House Trades and Company Filings

Browse House members' reported trades, inspect company financials, and ask questions with sources from public disclosures. Trade browsing spans the collected House filings; detailed company reports and filing Q&A cover AAPL, MSFT, NVDA, AMZN, and JPM.

**Blog:** [docs/ms5/BLOG.md](docs/ms5/BLOG.md) (739 words) | **Video:** [docs/ms5/CapitolGains_video.mp4](docs/ms5/CapitolGains_video.mp4) (5:41)

## Final project guide

| Evaluated item | Where to find it |
| --- | --- |
| **GitHub repository (10%)**: technical depth, code quality, coverage, ML validation, coding style, and structure | [Application design and architecture](docs/ms4/DESIGN.md), [source code](src/), [test coverage and testing scope](docs/TESTING.md#coverage), [code style and checks](#tests-and-code-style), and the repository map below. For ML, see the [training and evaluation write-up](docs/ms3/README.md), [pipeline implementation](src/ml-pipeline/pipeline.py), and [latest run validation and recovery status](docs/ms5/README.md#retraining-recovery-and-remaining-submission-checks). |
| **Video presentation (50%)**: project explanation, technical approach, demo, challenges, and solutions | [Watch the final video](docs/ms5/CapitolGains_video.mp4). The [presentation script](docs/ms5/VIDEO_SCRIPT.md) includes speaker sections and demo cues. |
| **Blog post (30%)**: project value, accessible explanation, and visuals | [Read the final blog post](docs/ms5/BLOG.md), including the problem, solution, technical approach, results, screenshots, and [architecture diagram](docs/ms5/architecture.png). |

### Repository map

```text
.
|-- src/                           # Application, models, and deployment code
|   |-- frontend-app/              # React client, Express API, and browser tests
|   |-- data-collector/            # SEC and House filing collection
|   |-- data-processor/            # Extraction, financial reports, and indexing
|   |-- model-deploy/              # Embedding API
|   |-- trade-matcher/             # Ticker matching, training, evaluation, and API
|   |-- ml-pipeline/               # Six-step Vertex AI workflow
|   `-- deployment/                # Cloud deployment scripts and Kubernetes manifests
|-- docs/
|   |-- TESTING.md                 # Test suites, coverage results, and limitations
|   |-- DATA.md                    # Source filings and data snapshots
|   |-- ms3/                       # ML experiments, metrics, and pipeline evidence
|   |-- ms4/DESIGN.md              # User flows, architecture, and design decisions
|   `-- ms5/
|       |-- BLOG.md                # Final blog post
|       |-- CapitolGains_video.mp4 # Final presentation and demo
|       |-- VIDEO_SCRIPT.md        # Speaker script and demo cues
|       |-- architecture.png       # Blog architecture diagram
|       |-- README.md              # Final milestone guide and ML promotion thresholds
|       `-- evidence/              # Scaling log and retraining validation
|-- .github/workflows/
|   |-- ci.yml                     # Tests, coverage gates, lint, and type checks
|   |-- deploy.yml                 # Application deployment and rollback
|   `-- retrain.yml                # Model retraining and serving reload workflow
|-- scripts/                       # Local test and system-test runners
|-- docker-compose.yml             # Local end-to-end startup
`-- justfile                       # Setup, testing, lint, and coverage commands
```

Service tests live alongside the code in `src/*/tests/`; frontend browser tests are in `src/frontend-app/e2e/`. The [testing guide](docs/TESTING.md) documents how to run them and the recorded coverage results: 92–100% per Python service, 97.8% for Express, and 97.2% for React.

## Prerequisites and setup

```bash
docker compose up --build     # pulls data, chunks + embeds it, starts the app
```

No setup file is needed. SEC EDGAR asks every client for a name and contact email, and compose sends a project default; if you pull often, copy `.env.example` to `.env` and put in your own.

Open http://localhost:3000. It lands on House Members: pick a member to see their recorded trades, or open Companies for a ticker's report and ask something like "Who in Congress sold Microsoft stock?" and watch the answer stream in with its sources. The trade-matcher API's interactive docs are at http://localhost:8080/docs. Stop with `Ctrl+C`, or `docker compose down` (add `-v` to also delete the database).

Members and their trades come from the deployed trade-matcher API by default (it scales to zero, so the very first request after it has been idle can fail with "Trade data is temporarily unavailable."; Try again loads it). Its batch predictions (about 20,000 matched trades) are produced by the Vertex pipeline into a private bucket, so the local trade-matcher container has none unless `TRADE_PREDICTIONS_URI` points at a predictions file. The local container still serves `/match` and the docs at :8080. To run with no network calls to the cloud, start with `TRADE_API_URL=http://trade-matcher:8080`; the member pages then say "Trade data is temporarily unavailable." and Companies and Ask still work.

Needs [Docker Desktop](https://www.docker.com/products/docker-desktop/) with about 8 GB of memory. The first run takes about 5-15 minutes, mostly image builds. A clean run from a fresh clone took about 3 minutes on an 18-core Mac, including the data download. Later runs skip finished steps and start in seconds.

## Usage and examples

- **House Members** (home page): every member with recorded trades. Pick one to see each trade's date, company, buy or sell, and dollar range. "(?)" means the model wasn't sure of the ticker, and "scanned" means the row came from OCR.
- **Companies**: a report for AAPL, MSFT, NVDA, AMZN or JPM, with 10-K numbers, 5-year trends (declines flagged) and the House trades in that stock.
- **Ask**: a question in plain English, for example "Who in Congress sold Microsoft stock?" or "What risks does NVIDIA list in its 10-K?". The answer streams in with numbered citations to the passages it used. Requests for investment advice are declined.
- **APIs**: the app's own API is documented at `/api/openapi.json`. The trade-matcher API:

```bash
curl -s localhost:8080/match -H 'Content-Type: application/json' -d '{"asset_text": "Alphabet Inc. - Class A Common Stock", "asset_type_code": "ST"}'
curl -s "localhost:8080/trades/MSFT?limit=5"
```

## Known issues and limitations

- The answer model is Gemma 3 1B, chosen so it runs on CPU with no API key. It sometimes misreads tables in the 10-K, so revenue-style questions can come back wrong. The report page's numbers are computed in code and are reliable.
- The RAG pipeline covers five tickers. Trades cover every company, but 10-K reports and Ask passages exist only for those five.
- Cloud Run scales to zero, so the first request after an idle period can be slow or fail once ("Try again" works).
- The model gives a wrong ticker on about 10% of test rows. 89% of those errors are companies missing from the SEC candidate list (OTC and renamed companies), so the fix is a better list, not a bigger model. Of the 122 scanned PTRs, 28 couldn't be read by OCR.
- The GKE cluster runs on spot nodes to keep costs down. A reclaimed node reschedules its pods within a minute or two, and an on-demand pool is added for live demos.
- More, with next steps: [`docs/ms4/DESIGN.md` section 11](docs/ms4/DESIGN.md#11-known-limitations-and-next-steps).

## Milestone 5 deliverables

MS5 runs the app on Kubernetes, deploys to the cluster on every merge to main, and retrains the trade-matcher when new filings arrive, shipping a new model only if it passes the promotion gate. Full write-up: [`docs/ms5/README.md`](docs/ms5/README.md).

| Deliverable | Where |
| --- | --- |
| Kubernetes deployment (GKE): 4 Deployments, LoadBalancer, Cloud SQL proxy sidecar, Workload Identity, probes and resource requests | [`src/deployment/k8s/`](src/deployment/k8s), [`src/deployment/README.md#kubernetes-on-gke-ms5`](src/deployment/README.md#kubernetes-on-gke-ms5) |
| Manual scaling, with commands and logs | [`src/deployment/k8s_scale_demo.sh`](src/deployment/k8s_scale_demo.sh), [`docs/ms5/evidence/`](docs/ms5/evidence) |
| CI: unit tests for every container, integration tests on every PR | [`.github/workflows/ci.yml`](.github/workflows/ci.yml), [`docs/TESTING.md`](docs/TESTING.md) |
| CD: deploy to the cluster on merge to main, smoke test, roll back on failure | [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) (`deploy-gke` job), [`src/deployment/9_deploy_gke.sh`](src/deployment/9_deploy_gke.sh) |
| Coverage >= 70%, plus the list of what isn't tested and why | [`docs/TESTING.md#coverage`](docs/TESTING.md#coverage): 92-100% per Python service, Express 97.8%, React 97.2% |
| ML workflow: retrain on new data or code changes, deploy only past the thresholds | [`.github/workflows/retrain.yml`](.github/workflows/retrain.yml), [`src/data-collector/check_new_ptrs.py`](src/data-collector/check_new_ptrs.py), [thresholds](docs/ms5/README.md#promotion-thresholds) |
| Final video, blog post, video script, showcase QR code | [`docs/ms5/CapitolGains_video.mp4`](docs/ms5/CapitolGains_video.mp4), [`docs/ms5/BLOG.md`](docs/ms5/BLOG.md), [`docs/ms5/VIDEO_SCRIPT.md`](docs/ms5/VIDEO_SCRIPT.md), [`docs/ms5/showcase_qr.png`](docs/ms5/showcase_qr.png) |

## Milestone 4 deliverables

MS4 adds the user-facing application on top of the MS2 pipeline and the MS3 model: a React frontend (House Members, per-member trades, company reports, streamed cited answers), CI that builds, lints and tests every commit with a coverage gate, and a system test suite. The design document is [`docs/ms4/DESIGN.md`](docs/ms4/DESIGN.md); the testing write-up is [`docs/TESTING.md`](docs/TESTING.md).

| Deliverable | Where |
| --- | --- |
| 1. Application design document: mockups + user flows, solution and technical architecture, data-flow and sequence diagrams, API contract, code organization | [`docs/ms4/DESIGN.md`](docs/ms4/DESIGN.md) |
| 2. Frontend + API, one command, no manual configuration | [`docker-compose.yml`](docker-compose.yml): `docker compose up --build`, no `.env` needed. UI: **http://localhost:3000** (React, [`src/frontend-app/client`](src/frontend-app/client)); its API: `http://localhost:3000/api/*` (Express, [`src/frontend-app/server`](src/frontend-app/server)); trade-matcher API: **http://localhost:8080/docs** (FastAPI, [`src/trade-matcher`](src/trade-matcher)). Every view has explicit loading, error and empty states; answers stream with Stop/Retry. |
| Screenshots / demo of the frontend talking to the API end to end | Live deployment captures: [`docs/ms4/evidence/`](docs/ms4/evidence). Fixture-backed captures of every UI state, plus a streaming walkthrough video: [`docs/evidence/frontend-react/`](docs/evidence/frontend-react) |
| 3. CI: build, lint and tests on every commit / PR | [`.github/workflows/ci.yml`](.github/workflows/ci.yml), on every push to `milestone4` and every PR to `main`: lint and type checks, dependency audit, all test suites with coverage gates, image builds, browser and seeded-stack system tests. One required check, `MS4 CI complete`. Coverage and test counts go to the run summary. Job-by-job table: [`docs/TESTING.md#ci`](docs/TESTING.md#ci) |
| 4. Unit, integration and system tests, coverage reports in CI, >= 50% on API/backend code | Unit, integration and system tests, plus smoke, acceptance, property-based and model-quality tests ([`docs/TESTING.md`](docs/TESTING.md#at-a-glance)). Gates: 70% on every Python service and Express (MS5), 60% React. Measured: 92-100% per Python service, Express 97.8%, React 97.2% |
| 5. Test documentation: tools, how to run locally | [`docs/TESTING.md`](docs/TESTING.md); one command per kind with [`justfile`](justfile) (`just test-unit`, `just test-acceptance`, `just coverage`, ...), or `scripts/run_tests.sh [--unit\|--all]`, `scripts/run_system_tests.sh` |
| Changes since MS3 | [`docs/ms4/README.md`](docs/ms4/README.md) |

## Milestone 3 deliverables

The trade-matcher is a fine-tuned small LLM, plus a retrieval shortlist, that maps every House trade row to a ticker and flags uncertain matches. MS3 adds W&B tracking, Vertex AI training, a Vertex AI pipeline, a Cloud Run API, and monitoring. The full write-up, with reproduce/deploy/pipeline instructions and results, is in **[`docs/ms3/README.md`](docs/ms3/README.md)**.

| Deliverable | Where |
| --- | --- |
| Model + training (W&B, Vertex AI custom job) | [`src/trade-matcher`](src/trade-matcher) ([results](src/trade-matcher/README.md#results)), [`src/ml-pipeline/run_vertex.py`](src/ml-pipeline/run_vertex.py) |
| Vertex AI pipeline (6 steps, PDFs to batch predictions) | [`src/ml-pipeline/pipeline.py`](src/ml-pipeline/pipeline.py) |
| Cloud Run API: endpoints, schemas, curl examples | [`docs/ms3/API.md`](docs/ms3/API.md) |
| Monitoring: logs, metrics, dashboard, alert | [`docs/ms3/MONITORING.md`](docs/ms3/MONITORING.md) |
| Deploy/redeploy (GitHub Actions, scripts) | [`.github/workflows/ml.yml`](.github/workflows/ml.yml), [`src/deployment`](src/deployment) |
| Evidence (W&B run, deployed API responding) | [`docs/ms3/evidence/`](docs/ms3/evidence): [W&B run](docs/ms3/evidence/wandb_vertex_run.jpg), [live API curl screenshot](docs/ms3/evidence/live_api_curl_screenshot.jpg) |
| Changes since MS2 | [`docs/ms3/README.md#changes-since-milestone-2`](docs/ms3/README.md#changes-since-milestone-2) |

## Milestone 2 deliverables

| Deliverable | Where |
| --- | --- |
| Running instances (screenshots) | Docker Desktop, from a fresh clone of `milestone2`: [`docs/evidence/docker_desktop_containers.png`](docs/evidence/docker_desktop_containers.png); terminal: [`docs/evidence/docker_compose_ps.png`](docs/evidence/docker_compose_ps.png) |
| Dockerfile + `pyproject.toml`/`uv.lock` per container | [`src/*/`](src): every Python container ([data-collector](src/data-collector), [data-processor](src/data-processor), [model-deploy](src/model-deploy)) has its own `pyproject.toml` + `uv.lock`. Two containers aren't Python: [frontend-app](src/frontend-app) is Node, so it pins dependencies with `package.json` + `package-lock.json`; [llm](src/llm) is the Ollama server binary with the model baked in, so it has no packages to manage. `pgvector` is the official `pgvector/pgvector:0.8.0-pg17` image. |
| One-command pipeline | [`docker-compose.yml`](docker-compose.yml) |
| Pipeline documentation + run instructions | This README and each service's README |
| Data versioning: which data each container used | [Data versions](#data-versions) below, [`docs/DATA.md`](docs/DATA.md) |
| RAG: chunking, vectorization, vector DB | [`src/data-processor`](src/data-processor), [`src/model-deploy`](src/model-deploy), pgvector in [`docker-compose.yml`](docker-compose.yml) |
| End-to-end retrieval example (query -> context -> answer) | [`docs/RAG_EXAMPLE.md`](docs/RAG_EXAMPLE.md), raw responses in [`docs/evidence/*.json`](docs/evidence) |
| Logs from a full run | [`docs/evidence/logs/`](docs/evidence/logs) |
| Mock-up + working app | MS1 sketch [`docs/mockup.png`](docs/mockup.png); app [`docs/evidence/app_report_page.png`](docs/evidence/app_report_page.png), [`app_financials.png`](docs/evidence/app_financials.png), [`app_ask_answer.png`](docs/evidence/app_ask_answer.png) |
| Slides | [`docs/slides/CapitolGains_MS2.pptx`](docs/slides/CapitolGains_MS2.pptx) (speaker notes included) |
| Tests | See the [current testing guide](docs/TESTING.md) for automated suites, coverage, and CI checks. |
| Cloud deployment | Live at **https://frontend-app-64dmk7w5la-uc.a.run.app** (Cloud Run + Cloud SQL, deployed 2026-10-20 with data snapshot `139f9cc7e3db`). Scripts and architecture: [`src/deployment/`](src/deployment); automatic deploy on merge to `main`: [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) |

## Pipeline

```mermaid
flowchart LR
    SEC[(SEC EDGAR<br/>XBRL + 10-Ks)] --> dc
    House[(House Clerk<br/>PTR PDFs)] --> dc
    dc["1. data-collector<br/>+ manifest.json"] -->|data/raw/| dp["4. data-processor<br/>10-K Items 1/1A/7, 80-word chunks<br/>+ report numbers (no model)"]
    dp <-->|chunk text / vectors| md["3. model-deploy<br/>bge-small embedder"]
    dp -->|chunks + vectors + data_version,<br/>reports table| db[("2. pgvector<br/>Postgres")]
    user((Browser)) --> web["7. frontend-app<br/>React + Express, localhost:3000"]
    web <-->|members, trades| tm["6. trade-matcher<br/>FastAPI, localhost:8080"]
    web <-->|question / vector| md
    web -->|nearest chunks for one ticker,<br/>report numbers| db
    web <-->|prompt / cited answer| llm["5. llm<br/>Gemma 3 1B (Ollama)"]
```

| # | Container | What it does | Memory |
| --- | --- | --- | --- |
| 1 | [`data-collector`](src/data-collector) | Downloads XBRL facts, 10-Ks, and House PTRs into `data/raw/`, writes `manifest.json` with a data snapshot ID, then exits | 512 MB |
| 2 | `pgvector` | Postgres with the pgvector extension; stores chunks and their vectors | 1 GB |
| 3 | [`model-deploy`](src/model-deploy) | FastAPI service that turns text into 384-number vectors (`BAAI/bge-small-en-v1.5`, no API key) | 2 GB |
| 4 | [`data-processor`](src/data-processor) | Computes each ticker's report numbers, year-over-year flags and House trades from XBRL and the PTRs (plain Python). Extracts PTR text and Items 1, 1A and 7 of the newest 10-K per company, splits it into 80-word chunks, embeds them, loads pgvector in one transaction, then exits | 1 GB |
| 5 | [`llm`](src/llm) | Gemma 3 1B (4-bit) served by Ollama on 4 CPUs; writes the answer. Not fine-tuned | 3 GB |
| 6 | [`trade-matcher`](src/trade-matcher) | FastAPI service: matches House trade rows to tickers (rule baseline, or the fine-tuned model if `TRADE_MODEL_URI` is set) and serves members and trades from a predictions file | 4 GB |
| 7 | [`frontend-app`](src/frontend-app) | React (Vite) client served by an Express API: House Members directory and per-member trades (from the trade-matcher), company reports with computed KPIs, flags and matched trades for the 5 tickers, and the Ask panel: retrieve 5 chunks for the company, add its exact numbers, then Gemma streams an answer citing them (Stop/Retry) | 512 MB |

Startup order comes from `depends_on` conditions. data-processor waits for data-collector to *finish successfully* and for pgvector and model-deploy to be *healthy*. frontend-app waits for data-processor to finish and llm to be healthy.

### Reruns and refreshing data

After the first run, `docker compose up` reuses what's there:
- data-collector skips the pull if `data/raw/manifest.json` exists.
- data-processor skips embedding if the database already holds chunks from **the same snapshot ID** and the same chunking (`PROCESSING_VERSION`). If either changed, it rebuilds. The report numbers are recomputed every run (about a second).

Each skip is logged. To re-download everything and rebuild the database:

```bash
REFRESH=1 docker compose up
```

### Logs

Every container appends one line per step to `logs/<container>.log` (gitignored): each file downloaded, each document chunked and loaded, each search with its top matches and answer. A full run's logs are saved in [`docs/evidence/logs/`](docs/evidence/logs).

## Data versions

- data-collector records every file it saves in `data/raw/manifest.json`: source URL, filing metadata and SHA-256. The **snapshot ID** is a 12-character hash of all the file hashes, so the same files always give the same ID. Two separate pulls on 2026-10-19 (a fresh clone and a `REFRESH=1` rerun) both produced `139f9cc7e3db`.
- sec.gov adds a bot-check `<script>` with a random path to every HTML page it serves, so the same 10-K downloaded on two days used to get two different hashes. data-collector strips that tag before hashing (`clean_sec_html`, tested). Files that really change, like the House index or a company's XBRL file after a new filing, still change the ID.
- data-processor logs the snapshot it used and stores it on every row (`chunks.data_version`).
- frontend-app returns `data_version` with every search and answer, and logs it.
- [`docs/DATA.md`](docs/DATA.md) lists every SEC filing and House report behind the current snapshot, with links. Regenerate it with `cd src/data-collector && uv run make_data_doc.py`.

The House PTR list is "the newest 100 filings of the year", so a pull on a later day gives a new snapshot. That's expected, and the ID makes the change visible. In the cloud the same manifest lives in the `capitolgains-512204-data` bucket, so the deployed app reports the same snapshot ID. For MS3 we versioned data with snapshot manifests and a dataset hash stored in that bucket instead of DVC (see [`docs/ms3/README.md`](docs/ms3/README.md)).

## What's computed and what's the model

Financial numbers come from code; the model only writes sentences.

| Part | How | Why |
| --- | --- | --- |
| Revenue, net income, net margin, cash flow, EPS (5 years) | Plain Python over SEC XBRL (`src/data-processor/report_data.py`) | A 1B model can't be trusted with arithmetic; these must be exact and repeatable |
| Year-over-year flags ("Net income fell 55% in FY2023") | Plain Python: any metric down 2%+, turned negative, or margin down 2+ points | A 10-K won't always say revenue fell; the numbers will. Tracking 5 years catches it |
| House trades, days to disclose | Regex over PTR PDF text, filing date − trade date | Structured data, so the table is exact |
| Which passages to show | Embedding search (bge-small + pgvector), filtered to one ticker | Finds relevant 10-K text without keyword rules |
| Which companies | Tickers or names in the question ("Compare Apple and Microsoft"), else the open report | Each company gets its own share of the 5 results |
| The written answer | Gemma 3 1B, temperature 0, fixed seed, stored by prompt hash | Turns the passages and the `[F]` numbers into 2-3 cited sentences. The same prompt always returns the same stored answer, even across restarts |

Same data and same question give the same answer, word for word. Temperature 0 alone didn't guarantee that (Ollama answered a prompt differently the second time it saw it), so answers are stored in Postgres under a SHA-256 of the exact prompt and model; see `docs/RAG_EXAMPLE.md`. Deterministic isn't the same as correct: the 1B model still misplaces dates and cites the wrong source sometimes.

The prompt gives the model the exact numbers as `[F]` and tells it not to calculate new ones. The page shows the same `[F]` block under each answer, so a reader can check the model against the numbers.

Still being decided: how much of the 10-K summary to make deterministic (e.g. parsing every table) versus leaving to the model. See `TODO.md`.

## Credentials

- The only secret-like value is the SEC contact string `SEC_USER_AGENT`. Compose has a project default; to use your own, put it in `.env` (gitignored; `.env.example` is the template).
- The local pipeline uses **no cloud credentials and no API keys**: every data source is public, and both models run in our containers.
- The Postgres password in `docker-compose.yml` is for a local-only database that isn't exposed outside Docker's network.
- On Cloud Run (see [`src/deployment/`](src/deployment)), there are no key files. Each service runs as a service account and gets short-lived tokens from the metadata server. `DATABASE_URL` and `SEC_USER_AGENT` come from Secret Manager, and private services are called with Google identity tokens (`USE_GCP_AUTH=1`).

## Changes since Milestone 1

- **pgvector instead of ChromaDB:** one Postgres for vectors now and the numbers and trades tables later, with standard SQL and transactions.
- **Separate embedder container:** documents and questions must use the same model. One service guarantees that, and the model is baked into the image.
- **Only the newest 10-K per company is embedded, and only Items 1, 1A and 7:** as planned in MS1. Dropping the cover page, contents and exhibits cut the chunks from 4,653 to 1,556 and stopped cover pages from crowding out real passages. The other 20 10-Ks are pulled and listed in DATA.md.
- **5 example stocks instead of 100:** keeps a first run short.
- **Ask box moved to the top of the page**, and answers come from a local Gemma 3 1B, so no API key is needed to run it.
- **Search is filtered to the companies in the question (or the open report),** after the first version answered an NVIDIA question from Microsoft's 10-K (see the RAG example).
- **Report numbers are computed in Python, not by the LLM,** and the 5-year view flags declines.

## Tests and code style

```bash
scripts/run_tests.sh        # Python suites with coverage, JavaScript lint and unit tests
scripts/run_tests.sh --all  # Also run Express integration and Playwright browser tests
```

The first runs every Python suite with its 70% coverage gate, then ESLint, the Express tests and the React tests. `--all` adds the seeded-stack system tests, which need Docker. With [`just`](https://just.systems) installed, `just` lists one command per kind of test (`just test-unit`, `just test-smoke`, `just coverage`, ...). Counts, coverage and the full list: [`docs/TESTING.md`](docs/TESTING.md).

Formatting and linting use [Ruff](https://docs.astral.sh/ruff/) through pre-commit. Install the hooks once after cloning, and they run on every commit:

```bash
uvx pre-commit install          # or: pip install pre-commit && pre-commit install
uvx pre-commit run --all-files  # run by hand
```

## Deployment and CI/CD

For the shared-password login, session cookies, and Cloudflare root-domain setup, see [Site access](docs/SITE_ACCESS.md). Run `bash src/deployment/setup_site_auth.sh` before the first authenticated deployment.

The app runs on GCP at **https://frontend-app-64dmk7w5la-uc.a.run.app**: three Cloud Run services (frontend-app public; model-deploy and llm private), two Cloud Run jobs (data-collector, data-processor), raw data in a Cloud Storage bucket, pgvector on Cloud SQL, and secrets in Secret Manager. The same images and code run locally and in the cloud; only the environment variables differ.

`.github/workflows/ci.yml` runs on every push to `milestone4` and every pull request to `main`: lint, tests with coverage gates, image builds, browser and system tests, summarized in one `MS4 CI complete` check ([`docs/TESTING.md#ci`](docs/TESTING.md#ci)). `.github/workflows/deploy.yml` deploys every merge to `main` to Cloud Run and then to the GKE cluster with keyless (Workload Identity Federation) auth, tagging images with the commit SHA; `.github/workflows/retrain.yml` retrains the trade-matcher on new filings. Architecture, scripts, costs and setup: [`src/deployment/README.md`](src/deployment/README.md).

## Local development without Docker

Install [uv](https://docs.astral.sh/uv/getting-started/installation/). Each Python service has its own `pyproject.toml` and `uv.lock`: run `uv sync` inside its folder (e.g. `src/data-processor/`), then `uv run pytest` or `uv run <script>`. To pull the data without Docker: `SEC_USER_AGENT=... scripts/setup_data.sh`.

## Repo layout

```
src/data-collector/   pull_data.py (download + manifest), make_data_doc.py (docs/DATA.md)
src/data-processor/   preprocess.py (extract, 10-K items, chunk, embed, load pgvector), report_data.py (numbers, flags, trades)
src/model-deploy/     embedding API (FastAPI + fastembed)
src/llm/              Gemma 3 1B on Ollama (writes the answers)
src/frontend-app/     React (Vite) client in client/, Express API in server/*.cjs (report, search, ask + streaming, members, trades),
                      tests/ (node:test, Vitest, HTTP integration), e2e/ (Playwright + fixture server)
src/trade-matcher/    MS3: trade row -> ticker model (extract, dataset, baseline, train, eval, predict) + FastAPI service
src/ml-pipeline/      MS3: Vertex AI pipeline (KFP) + Vertex AI training job submitter
src/deployment/       Cloud Run + Cloud SQL deploy scripts, k8s/ manifests + GKE scripts (MS5), CI/CD setup, hosting notes
docs/                 DATA.md, RAG_EXAMPLE.md, TESTING.md, mockup.png, evidence/, ms3/ (write-up, API, monitoring), ms4/ (design doc, evidence), ms5/ (K8s, ML workflow, blog, video script)
scripts/              run_tests.sh, run_system_tests.sh, setup_data.sh
justfile              one command per check: just lint, just typecheck, just test-unit ... just test-acceptance, just coverage
docker-compose.ci.yml seeded test stack for the system tests (see docs/TESTING.md)
data/                 pulled data (gitignored, see data/README.md)
TODO.md               next steps
```
