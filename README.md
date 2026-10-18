# CapitolGains

Enter a ticker and get a short, sourced report built from SEC filings and House trade disclosures.
This repo runs the end-to-end pipeline for 5 example stocks (AAPL, MSFT, NVDA, AMZN, JPM).

## Run it (one command)

```bash
cp .env.example .env          # then put your email in SEC_USER_AGENT (SEC requires a contact on every request)
docker compose up --build     # pulls data, chunks + embeds it, starts the app
```

Open http://localhost:3000 and ask something like "Who in Congress sold Microsoft stock?". Stop with `Ctrl+C`, or `docker compose down` (add `-v` to also delete the database).

Needs [Docker Desktop](https://www.docker.com/products/docker-desktop/) with about 8 GB of memory. The first run takes about 5-15 minutes, mostly image builds. A clean run took 2.5 minutes on an 18-core Mac after the images were built. Later runs skip finished steps and start in seconds.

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
| Mock-up + working app skeleton | MS1 sketch [`docs/mockup.png`](docs/mockup.png); app [`docs/evidence/app_report_page.png`](docs/evidence/app_report_page.png), [`app_ask_answer.png`](docs/evidence/app_ask_answer.png) |
| Slides | [`docs/slides/CapitolGains_MS2.pptx`](docs/slides/CapitolGains_MS2.pptx) (speaker notes included) |
| Tests | `scripts/run_tests.sh` (15 tests across 3 services) |
| Cloud deployment (prepared, not yet run) | [`src/deployment/`](src/deployment) |

## Pipeline

```mermaid
flowchart LR
    SEC[(SEC EDGAR<br/>XBRL + 10-Ks)] --> dc
    House[(House Clerk<br/>PTR PDFs)] --> dc
    dc["1. data-collector<br/>+ manifest.json"] -->|data/raw/| dp["4. data-processor<br/>extract text, 80-word chunks"]
    dp <-->|chunk text / vectors| md["3. model-deploy<br/>bge-small embedder"]
    dp -->|chunks + vectors + data_version| db[("2. pgvector<br/>Postgres")]
    user((Browser)) --> web["6. frontend-app<br/>Node, localhost:3000"]
    web <-->|question / vector| md
    web -->|nearest chunks| db
    web <-->|prompt / cited answer| llm["5. llm<br/>Gemma 3 1B (Ollama)"]
```

| # | Container | What it does | Memory |
| --- | --- | --- | --- |
| 1 | [`data-collector`](src/data-collector) | Downloads XBRL facts, 10-Ks, and House PTRs into `data/raw/`, writes `manifest.json` with a data snapshot ID, then exits | 512 MB |
| 2 | `pgvector` | Postgres with the pgvector extension; stores chunks and their vectors | 1 GB |
| 3 | [`model-deploy`](src/model-deploy) | FastAPI service that turns text into 384-number vectors (`BAAI/bge-small-en-v1.5`, no API key) | 2 GB |
| 4 | [`data-processor`](src/data-processor) | Extracts text from PTR PDFs and the newest 10-K per company, splits it into 80-word chunks, embeds them, loads pgvector in one transaction, then exits | 1 GB |
| 5 | [`llm`](src/llm) | Gemma 3 1B (4-bit) served by Ollama on 4 CPUs; writes the answer. Not fine-tuned (that's MS3) | 3 GB |
| 6 | [`frontend-app`](src/frontend-app) | Report page (placeholder numbers for now) with a live Ask box: retrieve 5 chunks, then Gemma answers citing them | 512 MB |

Startup order comes from `depends_on` conditions. data-processor waits for data-collector to *finish successfully* and for pgvector and model-deploy to be *healthy*. frontend-app waits for data-processor to finish and llm to be healthy.

### Reruns and refreshing data

After the first run, `docker compose up` reuses what's there:
- data-collector skips the pull if `data/raw/manifest.json` exists.
- data-processor skips embedding if the database already holds chunks from **the same snapshot ID**. If the data changed, it rebuilds.

Each skip is logged. To re-download everything and rebuild the database:

```bash
REFRESH=1 docker compose up
```

### Logs

Every container appends one line per step to `logs/<container>.log` (gitignored): each file downloaded, each document chunked and loaded, each search with its top matches and answer. A full run's logs are saved in [`docs/evidence/logs/`](docs/evidence/logs).

## Data versions

- data-collector records every file it saves in `data/raw/manifest.json`: source URL, filing metadata and SHA-256. The **snapshot ID** is a 12-character hash of all the file hashes, so the same files always give the same ID. Two separate pulls on 2026-10-18 both produced `79cd94674f58`.
- data-processor logs the snapshot it used and stores it on every row (`chunks.data_version`).
- frontend-app returns `data_version` with every search and answer, and logs it.
- [`docs/DATA.md`](docs/DATA.md) lists every SEC filing and House report behind the current snapshot, with links. Regenerate it with `cd src/data-collector && uv run make_data_doc.py`.

The House PTR list is "the newest 100 filings of the year", so a pull on a later day gives a new snapshot. That's expected, and the ID makes the change visible. DVC with a Cloud Storage remote replaces this in MS3, once the GCP project has billing.

## Credentials

- The only secret-like value is the SEC contact string `SEC_USER_AGENT`. It lives in `.env` (gitignored; `.env.example` is the template), and compose passes it to data-collector only.
- The local pipeline uses **no cloud credentials and no API keys**: every data source is public, and both models run in our containers.
- The Postgres password in `docker-compose.yml` is for a local-only database that isn't exposed outside Docker's network.
- On Cloud Run (see [`src/deployment/`](src/deployment)), there are no key files. Each service runs as a service account and gets short-lived tokens from the metadata server. `DATABASE_URL` and `SEC_USER_AGENT` come from Secret Manager, and private services are called with Google identity tokens (`USE_GCP_AUTH=1`).

## Changes since Milestone 1

- **pgvector instead of ChromaDB:** one Postgres for vectors now and the numbers and trades tables later, with standard SQL and transactions.
- **Separate embedder container:** documents and questions must use the same model. One service guarantees that, and the model is baked into the image.
- **Only the newest 10-K per company is embedded:** fast on a laptop CPU; the other 20 are pulled and listed in DATA.md.
- **5 example stocks instead of 100:** keeps a first run short.
- **Ask box moved to the top of the page**, and answers come from a local Gemma 3 1B, so no API key or billing is needed.
- **Fixed 80-word chunks for now:** splitting 10-Ks by Item 1/1A/7 is next. The RAG example shows why: cover-page chunks crowd out real content.

## Tests

```bash
scripts/run_tests.sh
```

This runs pytest for data-collector (5 tests) and data-processor (6), plus `node --test` for frontend-app (4). Node runs in a throwaway container if it isn't installed. Each service README says what its tests cover.

## Local development without Docker

Install [uv](https://docs.astral.sh/uv/getting-started/installation/). Each Python service has its own `pyproject.toml` and `uv.lock`: run `uv sync` inside its folder (e.g. `src/data-processor/`), then `uv run pytest` or `uv run <script>`. To pull the data without Docker: `SEC_USER_AGENT=... scripts/setup_data.sh`.

## Repo layout

```
src/data-collector/   pull_data.py (download + manifest), make_data_doc.py (docs/DATA.md)
src/data-processor/   preprocess.py (extract, chunk, embed, load pgvector)
src/model-deploy/     embedding API (FastAPI + fastembed)
src/llm/              Gemma 3 1B on Ollama (answers now; fine-tuning target in MS3)
src/frontend-app/     Express server + static report page
src/deployment/       Cloud Run deploy scripts and hosting options (not yet run)
docs/                 DATA.md, RAG_EXAMPLE.md, mockup.png, evidence/
scripts/              run_tests.sh, setup_data.sh
data/                 pulled data (gitignored, see data/README.md)
TODO.md               next steps
```
