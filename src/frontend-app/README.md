# frontend-app

Node/Express web app at http://localhost:3000: the report page from the MS1 sketch plus the live Ask box.

| Endpoint | What it does |
| --- | --- |
| `GET /` | Report page (`public/`). KPIs, summary and trades are placeholder data for now (see `TODO.md`). |
| `POST /api/search` `{"query"}` | Embed the question (model-deploy), return the 5 closest chunks from pgvector by cosine distance |
| `POST /api/ask` `{"query"}` | Same retrieval, then the `llm` service (Gemma 3 1B) writes a 2-3 sentence answer citing the chunks as [1]-[5]. If the LLM is down it still returns the passages. |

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

Covers question trimming and the 500-character cap, prompt numbering for citations, and that both endpoints reject an empty question with a 400.
