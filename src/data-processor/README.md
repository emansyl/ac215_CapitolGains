# data-processor

Turns the raw documents into searchable chunks in the vector database, and computes the numbers on the report page.

| | |
| --- | --- |
| **Input** | `data/raw/` and `manifest.json` from data-collector (mounted read-only) |
| **Output** | Postgres table `chunks` in pgvector: `doc_type, ticker, source, source_url, section, chunk_index, content, data_version, processing_version, embedding VECTOR(384)` plus an HNSW cosine index. Table `reports`: one row per ticker with its numbers, flags and trades (`report_data.py`) |
| **Calls** | `model-deploy` `/embed` (64 chunks per request) |
| **Logs** | `logs/data-processor.log`, one line per document |

Steps:
1. Read the manifest's snapshot ID. Every row gets it in `data_version`, so the database shows which data it was built from.
2. **Report numbers** (`report_data.py`, plain Python, no model), rebuilt on every run because it takes about a second:
   - 5 fiscal years of revenue, net income, operating cash flow and diluted EPS from the SEC XBRL file, using full-year 10-K facts only and the most recently filed value for each year. Net margin is net income / revenue.
   - Year-over-year flags: any metric that fell 2% or more, turned negative, or a net margin that fell 2+ points. This is how the report catches "revenue went down" even when the 10-K text doesn't say it.
   - House trades parsed from the PTR PDFs (date, member, buy/sell, amount range), with days to disclose = filing date − trade date (the STOCK Act allows 45).
   - EPS uses only the years in the newest 10-K, because older filings aren't restated for stock splits (NVIDIA's 2024 10-for-1 split would look like a 96% drop).
3. Extract text: PTR PDFs with `pypdf`; 10-K HTML with regex tag stripping (drops `<script>`, `<style>`, and the hidden inline-XBRL header).
4. Keep only 10-K **Items 1, 1A and 7** (business, risk factors, management's discussion). Each item runs from its heading to the next later item's heading; the table of contents and cross-references ("see Item 1A on pages 9-31") are skipped. The cover page, exhibits and financial-statement notes are dropped. JPMorgan's Item 7 is only a pointer to its annual report, so JPM has Items 1 and 1A.
5. Split into 80-word chunks (about 3-5 sentences; small enough that one chunk is about one thing). Each chunk keeps its `section`.
6. Embed and insert, all in **one transaction**: if anything fails, the old tables are kept as they were.

Only the newest 10-K per company is embedded (`TEN_KS_PER_COMPANY = 1`): 1,556 chunks, about a minute on a laptop CPU.

Reruns skip the embedding when the database already holds chunks from the same snapshot and the same `PROCESSING_VERSION`. A new snapshot, a chunking change, or `REFRESH=1` rebuilds the table.

## Run alone

```bash
# from the repo root; starts pgvector and model-deploy too
docker compose up --build data-processor
```

## Tests

```bash
cd src/data-processor && uv run pytest
```

Covers chunk sizes, NUL-character removal (Postgres rejects them), HTML/XBRL stripping, picking the newest 10-K, reading the manifest, 10-K item splitting (table of contents, cross-references, split words like "B USINESS", short pointers), and the report numbers: full-year facts and restatements, split-safe EPS, year-over-year flags, PTR row parsing and days to disclose.
