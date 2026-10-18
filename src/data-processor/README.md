# data-processor

Turns the raw documents into searchable chunks in the vector database.

| | |
| --- | --- |
| **Input** | `data/raw/` and `manifest.json` from data-collector (mounted read-only) |
| **Output** | Postgres table `chunks` in pgvector: `doc_type, ticker, source, source_url, chunk_index, content, data_version, embedding VECTOR(384)` plus an HNSW cosine index |
| **Calls** | `model-deploy` `/embed` (64 chunks per request) |
| **Logs** | `logs/data-processor.log`, one line per document |

Steps:
1. Read the manifest's snapshot ID. Every row gets it in `data_version`, so the database shows which data it was built from.
2. Extract text: PTR PDFs with `pypdf`; 10-K HTML with regex tag stripping (drops `<script>`, `<style>`, and the hidden inline-XBRL header).
3. Split into 80-word chunks (about 3-5 sentences; small enough that one chunk is about one thing).
4. Embed and insert, all in **one transaction**: if anything fails, the old table is kept as it was.

Only the newest 10-K per company is embedded (`TEN_KS_PER_COMPANY = 1`). On a laptop CPU in Docker this takes a few minutes; all 25 10-Ks would be ~5x longer.

Reruns skip the work when the database already holds chunks from the same snapshot. A new snapshot, or `REFRESH=1`, rebuilds the table.

## Run alone

```bash
# from the repo root; starts pgvector and model-deploy too
docker compose up --build data-processor
```

## Tests

```bash
cd src/data-processor && uv run pytest
```

Covers chunk sizes, NUL-character removal (Postgres rejects them), HTML/XBRL stripping, picking the newest 10-K, and reading the manifest.
