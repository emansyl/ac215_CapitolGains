# Milestone 2 handoff: what's left and why

> **Status (Oct 18):** gap items 1-9 are done; see the "Milestone 2 deliverables" table in the main README. Item 3 went with option (a), the local Gemma answer step. Item 6 used `src/llm` for the Gemma container. Remaining: slides, a fresh-clone run on a teammate's machine, and submitting the hash.
>
> **Update (Oct 19, after the TF check-in):** 10-Ks are now cut to Items 1, 1A and 7 before embedding, search is filtered to one ticker, and the report page shows real numbers, year-over-year flags and parsed House trades, all computed in Python (`src/data-processor/report_data.py`). The model gets those numbers as `[F]` instead of calculating. See "What's computed and what's the model" in the README.

**Due:** Tue Oct 20, 10:00 PM ET. Submit the **full commit hash of the `milestone2` branch** on Canvas.
**Graded by:** a 15-minute team presentation to our TF plus group and individual Q&A on the repo (see "Presentation prep").
**Branch:** do all Milestone 2 work on `milestone2` (this branch). LLM / MS3 work lives on `feature/trade-llm-api` and is not part of MS2.

## Where we are

`main` (commit `3d34f7d`) already runs a full local pipeline with one command, `docker compose up --build`:

```
data-pull → data/raw/ → preprocess (80-word chunks) → embedder (bge-small) → pgvector ← web (localhost:3000)
```

- **Data** (`scripts/pull_data.py`): 5 hardcoded stocks (AAPL, MSFT, NVDA, AMZN, JPM): SEC XBRL Company Facts, the 5 most recent 10-Ks each (25 total), and House PTR PDFs among the 100 newest of the year that mention those tickers (23 on Oct 15).
- **RAG**: preprocess embeds all PTRs plus the latest 10-K per company (4,653 chunks) into pgvector. The web app's Ask box embeds a question and returns the 5 nearest chunks.
- **App skeleton**: report page following the MS1 sketch, with placeholder data and a live Ask box.
- Per-container Dockerfile + `pyproject.toml`/`uv.lock` (`package.json` for the Node web app), step logs in `logs/`, reruns skip finished steps, `REFRESH=1` forces a redo.

## What our TF asked for (Oct 16)

> Double-check that your documentation includes **which SEC filings and House trade reports you used**, **one example query with the retrieved context and resulting answer**, and **a single command to run the full pipeline**. Post-training an LLM isn't required for MS2.

## Gap list

Each item: what to do, why it matters for grading, and when it's done.

### 1. Data manifest + list of sources used (TF ask #1, versioning requirement)

- **What:** have `pull_data.py` write `data/raw/manifest.json` with one entry per file: source URL, ticker, document type, accession number (10-K) or DocID (PTR), filing date, report date, member name (PTR), file size, SHA-256, pulled-at time. Compute a **snapshot ID** = short hash of the manifest's file hashes. Generate `docs/DATA.md` from it: a table of the 5 tickers + CIKs, the 25 10-Ks (mark the 5 that are embedded), and the PTRs (member, filing date, link).
- **Why:** the TF asked for exactly this, and today the 10-K URLs are not saved anywhere (we dropped the metadata files when simplifying). MS2 also requires "basic data/version tracking ... at minimum, document which data version each container uses".
- **Done when:** `docs/DATA.md` lists every file the pipeline used, each with a link, and a fresh run reproduces the same table.

### 2. Data version per container (versioning requirement)

- **What:** preprocess reads the snapshot ID from the manifest, stores it on every row in pgvector (`data_version` column), and logs it. `/api/search` returns it with results, and the web log line includes it. Document in the README: "each container logs and reports the data snapshot it used".
- **Why:** it satisfies "document which data version each container uses" without needing a cloud storage remote yet. DVC with a GCS remote is planned for MS3 (TODO.md), once billing exists.
- **Done when:** logs from data-pull, preprocess and web all show the same snapshot ID for one run.

### 3. End-to-end RAG example with an answer (TF ask #2)

- **What:** write `docs/RAG_EXAMPLE.md` with one real query, the top 5 retrieved chunks (source file, similarity, text) as returned by `/api/search`, and the resulting answer. **Decision needed** on what "answer" means:
  - **(a) Recommended:** add a local Gemma answer step. The Gemma 3 1B Ollama container already exists on `feature/trade-llm-api` (`services/gemma/`, tested locally at ~44 tokens/s on 4 CPUs, no cloud or billing needed). Bring it over with `git checkout feature/trade-llm-api -- services/gemma`, add it to compose, and add `POST /api/ask`, which retrieves the top 5 chunks and asks Gemma for a 2–3 sentence answer citing them as [1]–[5]. This is not post-training, so it fits MS2, and it gives a complete query → context → answer flow (good for the "flair" point).
  - **(b)** Retrieval only: the retrieved passages are the output, and LLM answers are framed as MS3. Less work, but the TF explicitly asked for an answer.
- **Why:** MS2 requires "at least one complete retrieval flow from query to retrieved context (documented with example input and output)", and the TF asked for the answer too.
- **Done when:** the doc shows real input and output copied from a run, including the data snapshot ID.

### 4. One command, truly one step after cloning (TF ask #3)

- **What:** restore `.env.example` (`SEC_USER_AGENT="CapitolGains AC215 your.name@school.edu"`) and put the run command at the very top of the README: `cp .env.example .env` (edit the email), then `docker compose up --build`.
- **Why:** today compose stops with an error if `.env` is missing; the course template also ships a `.env.example`.
- **Done when:** a teammate who has never run it goes from a fresh clone to a working search using only the README.

### 5. Evidence folder (deliverables 1–3)

- **What:** add `docs/evidence/` containing:
  - `docker-compose-ps.png` and a Docker Desktop screenshot showing the running containers ("screenshot of running instances")
  - a log excerpt from each container for one full run (`data-pull.log`, `preprocess.log`, `embedder.log`, `web.log`); `logs/` itself stays gitignored
  - `search_example.json`: the raw `/api/search` (and `/api/ask`) response for the RAG example
  - app screenshots: the report page and an Ask result
- **Why:** MS2 requires "evidence it works end-to-end (logs + a small sample input → output artifact)" and "logs showing pipeline runs with sample data". Our logs are gitignored, so none of this is in the repo today.
- **Done when:** every evidence item is linked from the README deliverables table (item 9).

### 6. Match the course template layout

- **What:** rename `services/` to `src/` using the template's names, each with `Dockerfile`, `pyproject.toml`, `README.md`, and `tests/`:

  | Today | Template name |
  | --- | --- |
  | `services/data-pull` + `scripts/pull_data.py` | `src/data-collector` |
  | `services/preprocess` | `src/data-processor` |
  | `services/embedder` | `src/model-deploy` (serves the embedding model) |
  | `services/web` | `src/frontend-app` |

  Update `docker-compose.yml`, `.dockerignore`, the README diagram, and the paths in the docs.
- **Why:** the "GitHub repository" score covers organization and reproducibility, and TFs navigate repos in the template's shape (`dlops-io/project-setup-template`, branch `milestone2`).
- **Done when:** `docker compose up --build` works from the new layout, and each service folder has a README saying what it does, its inputs and outputs, and how to run it alone.
- **Note:** `feature/trade-llm-api` will need a small rebase afterwards (`services/gemma` → `src/model-deploy` or similar).

### 7. Tests

- **What:** small pytest suites in each Python service's `tests/`:
  - data-collector: ticker regex on sample PTR text, manifest hash is stable for the same files, 10-K filter picks the right forms
  - data-processor: `chunk()` sizes, `html_text()` strips tags and the hidden XBRL header, NUL characters are removed, `TEN_KS_PER_COMPANY` picks the newest file
  - frontend-app: one Node test that `/api/search` rejects an empty query and truncates at 500 characters

  Run them with `uv run pytest` per service, and document that in each README.
- **Why:** the TF Q&A explicitly covers tests, and MS4 needs 50% coverage anyway.
- **Done when:** all tests pass locally and the README shows the command.

### 8. Credentials and design notes

- **What:** add short README sections:
  - **Credentials:** the only secret-like value is the SEC contact email, read from `.env` (gitignored) and passed in by compose. The MS2 pipeline uses no cloud credentials. The Postgres password in compose is local-only.
  - **Changes since MS1:** pgvector instead of ChromaDB (one Postgres for vectors and future tables), Ask box moved to the top of the page, only the latest 10-K per company embedded (CPU embedding ~7 chunks/s; all 25 would take ~50 min), 5 example stocks instead of 100.
- **Why:** the TF asks how containers get credentials, and MS2 asks us to "refine or extend the Milestone 1 design based on what you learned".
- **Done when:** both sections are in the README.

### 9. Mock-up and deliverables index

- **What:** save the MS1 wireframe (page 2 of `CapitolGains.pdf`) as `docs/mockup.png` next to an app screenshot. Add a **"Milestone 2 deliverables"** table at the top of the README mapping each required deliverable to the exact file or folder.
- **Why:** "all deliverables must be easy to find", and TFs grade from the repo.
- **Done when:** every row in the MS2 deliverables list has a working link.

## Decisions to make first

| Decision | Recommendation | Why |
| --- | --- | --- |
| What counts as the RAG "answer" | (a) local Gemma answer step | TF asked for an answer; the container is already built and needs no billing |
| How to track data versions | Manifest + snapshot ID | Simple, explainable, no cloud needed; DVC + GCS in MS3 |
| Rename to the template `src/` layout | Yes | Matches what TFs expect; about an hour |

## Suggested order

| Day | Work |
| --- | --- |
| Fri 10/16 | Decisions; items 1, 2, 4, 6 |
| Sat 10/17 | Item 3 (Gemma answer step if chosen), item 7, service READMEs |
| Sun 10/18 | Fresh-clone run **on a teammate's machine**; capture item 5 evidence and the item 3 example |
| Mon 10/19 | Items 8 and 9, slides, everyone walks through every service |
| Tue 10/20 | Final clean run, push `milestone2`, submit the full commit hash on Canvas |

## Presentation prep

- **Slides:** what we built (diagram), why (design choices and trade-offs: pgvector, separate embedder container, chunk size, latest-10-K-only), the live demo or RAG example, what's next (MS3 plan on `feature/trade-llm-api`: trade-to-ticker model, Vertex AI, Cloud Run).
- **Individual Q&A covers every part.** Each person should be able to run each container alone, explain its inputs and outputs, find it in the repo, and explain AI-assisted code they didn't write.
- **Likely questions:** why pgvector over ChromaDB; how compose orders startup (`depends_on` conditions); how reruns skip work and how `REFRESH` works; why preprocess loads in one transaction; how the snapshot ID ties data to containers; how the web app finds the nearest chunks (cosine distance `<=>`); why only one 10-K per company is embedded.

## Submission checklist

- [ ] All gap items done, or explicitly noted as MS3 in TODO.md
- [ ] Fresh clone + README steps work on a teammate's machine
- [ ] `docs/evidence/` populated and linked from the README
- [ ] `milestone2` pushed; full commit hash (`git rev-parse milestone2`) submitted on Canvas by 10:00 PM ET Oct 20
- [ ] `milestone2` merged into `main` after submission
