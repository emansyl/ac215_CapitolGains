# CapitolGains

Enter a ticker and get a short, sourced report built from SEC filings and House trade disclosures.
This repo currently runs a basic end-to-end pipeline for 5 example stocks (AAPL, MSFT, NVDA, AMZN, JPM).

## Local virtual environment

1. Install [uv](https://docs.astral.sh/uv/getting-started/installation/).
2. From the repo root, run `uv sync`. This creates `.venv/` with the packages in `pyproject.toml`.
3. Run scripts with `uv run <script>` (or `source .venv/bin/activate` first).

The root venv only has what `scripts/pull_data.py` needs. Each Python container has its own `pyproject.toml` and `uv.lock`, so to work on one outside Docker, run `uv sync` inside its folder (e.g. `services/preprocess/`). The web app uses `npm install` in `services/web/`.

## End-to-end pipeline (Docker Compose)

```mermaid
flowchart LR
    SEC[(SEC EDGAR<br/>XBRL + 10-Ks)] --> pull
    House[(House Clerk<br/>PTR PDFs)] --> pull
    pull["1. data-pull<br/>scripts/pull_data.py"] -->|data/raw/| pre["4. preprocess<br/>extract text, 80-word chunks"]
    pre <-->|chunk text / vectors| emb["3. embedder<br/>bge-small model"]
    pre -->|chunks + vectors| db[("2. pgvector<br/>Postgres")]
    user((Browser)) --> web["5. web<br/>Node, localhost:3000"]
    web <-->|question / vector| emb
    web -->|nearest chunks| db
```

| # | Container | What it does | Memory |
| --- | --- | --- | --- |
| 1 | `data-pull` | Downloads XBRL facts, 10-Ks, and House PTRs into `data/raw/`, then exits (skipped if `data/raw/` already has data) | 512 MB |
| 2 | `pgvector` | Postgres with the pgvector extension; stores chunks and their vectors | 1 GB |
| 3 | `embedder` | Small FastAPI service that turns text into 384-number vectors (`BAAI/bge-small-en-v1.5`, no API key) | 2 GB |
| 4 | `preprocess` | Extracts text from PTR PDFs and 10-Ks, splits it into 80-word chunks, embeds them, loads pgvector, then exits (skipped if the database already has chunks) | 1 GB |
| 5 | `web` | Report page (placeholder data for now) with a live Ask box; the back end embeds the question and returns the 5 closest chunks | 512 MB |

Compose starts them in order: `preprocess` waits for `data-pull` to finish and for `pgvector` and `embedder` to be healthy; `web` waits for `preprocess` to finish.

### Run it

1. Install and start [Docker Desktop](https://www.docker.com/products/docker-desktop/).
2. Create a `.env` file in the repo root with your contact email (SEC requires one):
   `SEC_USER_AGENT="CapitolGains AC215 your.name@school.edu"`
3. Run `docker compose up --build`. The first run takes about 12–15 minutes (image builds, ~2 min data download, ~10 min embedding). Later runs skip both and start in seconds.
4. Open http://localhost:3000 and ask something like "Who in Congress sold Microsoft stock?"
5. Stop with `Ctrl+C`, or `docker compose down` (add `-v` to also delete the database).

### Reruns and refreshing data

After the first run, `docker compose up` reuses what's already there: the data pull is skipped if `data/raw/` has data, and the embedding step is skipped if the database already has chunks. Each skip is logged. To re-download everything and rebuild the database:

```bash
REFRESH=1 docker compose up
```

Deleting the database (`docker compose down -v`) also makes the next run re-embed, but keeps the downloaded data.

### Logs

Every container appends one line per step to `logs/<container>.log` (gitignored), e.g. each file downloaded, each document chunked and loaded, and each search with its top matches.

## Repo layout

```
scripts/pull_data.py      pulls the raw data (also runnable locally: scripts/setup_data.sh)
services/<container>/     Dockerfile, pyproject.toml / package.json, and code for each container
docker-compose.yml        wires the 5 containers together
data/                     pulled data (gitignored, see data/README.md)
TODO.md                   LLM work and other next steps
```
