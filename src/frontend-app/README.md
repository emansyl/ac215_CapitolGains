# frontend-app

Node/Express web app at http://localhost:3000: the report page from the MS1 sketch, with real numbers and trades, plus the Ask box.

| Endpoint | What it does |
| --- | --- |
| `GET /` | Report page (`public/`): KPI cards, 5-year trend, year-over-year flags, sources and House trades for one ticker (AAPL by default; search any of the 5). Financials and Congress tabs show the full tables. The AI summary and Risks tab are next (`TODO.md`). |
| `GET /api/report/:ticker` | The ticker's row from the `reports` table, computed by data-processor in plain Python. 404 with the list of tickers for anything else. |
| `POST /api/search` `{"query", "ticker"?}` | Embed the question (model-deploy), return the closest chunks from pgvector by cosine distance for the companies in the question (see below) |
| `POST /api/ask` `{"query", "ticker"?}` | Same retrieval, plus the ticker's exact numbers as `[F]` (and its House trades if the question is about trading). For a trade question, code computes stats over every trade the MS3 trade-matcher matched to the ticker (only sales for "who sold", only purchases for "who bought"): count, date range, total range, largest bracket and who traded in it, and the most active members. Code writes that as the first lines of the answer (`trade_summary`), and the model adds what the passages say. If the trade-matcher is down, it uses the MS2 trade list as before. Then the `llm` service (Gemma 3 1B, temperature 0, fixed seed, stored by prompt hash) writes a 2-3 sentence answer citing `[F]` and [1]-[5]. If the LLM is down it still returns the passages. |

**Which companies:** every ticker or company name in the question ("Who sold Microsoft stock?" → MSFT; "Compare Apple and Microsoft" → AAPL + MSFT), otherwise the report open on the page, otherwise all five. Retrieval only searches those companies' 10-K chunks and the House reports that list their tickers, so a question about NVIDIA can't be answered from Microsoft's 10-K. With several companies, each gets its own share of the results.

**Deterministic answers:** answers are stored in the `answers` table under a SHA-256 of the exact prompt and model, and repeats return the stored answer (`"cached": true`). Temperature 0 alone wasn't enough: Ollama answered the same prompt differently the second time it saw it.

Each response includes `data_version`, the data snapshot the chunks came from. Every request is one line in `logs/frontend-app.log`.

Questions are trimmed and capped at 500 characters. Database text and model output are put on the page with `textContent`, never `innerHTML`.

On Cloud Run (`USE_GCP_AUTH=1`) it adds a Google identity token to calls to the private model-deploy and llm services. Locally no token is used.

## Run alone

```bash
docker compose up --build frontend-app   # starts everything it depends on
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' -d '{"query":"Who in Congress sold Microsoft stock?"}'
```

## Tests

```bash
cd src/frontend-app && npm install && npm test
# no local Node? run them in Docker:
docker run --rm -v "$PWD":/src:ro node:22-slim sh -c "cp -r /src /app && cd /app && npm ci && npm test"
```

Covers question trimming and the 500-character cap, prompt numbering for citations, the `[F]` facts block, picking the tickers from the question, merging per-company results, the answer key, adding trades only to trading questions, and that both endpoints reject an empty question with a 400.
