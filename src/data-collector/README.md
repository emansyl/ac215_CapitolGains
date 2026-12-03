# data-collector

Downloads the raw data for the 5 example stocks (AAPL, MSFT, NVDA, AMZN, JPM) and records exactly what it got.

| | |
| --- | --- |
| **Input** | Public APIs, no keys: SEC XBRL Company Facts, SEC EDGAR 10-K filings, House Clerk periodic transaction reports (PTRs) |
| **Output** | `data/raw/` (see `data/README.md`) plus `data/raw/manifest.json`: one entry per file with source URL, filing metadata and SHA-256, and a **snapshot ID** (12-char hash of all file hashes) |
| **Credentials** | `SEC_USER_AGENT` (a name + contact email, which SEC asks for on every request): a project default, overridden by `.env` locally or Secret Manager on Cloud Run |
| **Logs** | `logs/data-collector.log`, one line per file |

- Runs once and exits. If `manifest.json` already exists it skips the ~2 min pull; `REFRESH=1` wipes `data/raw/` and pulls again.
- The manifest is written last, so a crash halfway leaves no manifest and the next run starts over.
- `make_data_doc.py` turns the manifest into `docs/DATA.md` (the list of every filing and report the pipeline used).

## Run alone

```bash
# In Docker (from the repo root)
docker compose run --rm data-collector

# Without Docker
cd src/data-collector
export SEC_USER_AGENT="CapitolGains AC215 you@school.edu"   # optional; defaults to the project contact
uv run pull_data.py && uv run make_data_doc.py
```

## Tests

```bash
cd src/data-collector && uv run pytest
```

Covers the ticker regex on PTR text, the 10-K filter (skips 10-K/A amendments), stripping the rotating script tag sec.gov adds to every page (so the same 10-K always hashes the same), and that the snapshot ID is stable and changes when any file changes.
