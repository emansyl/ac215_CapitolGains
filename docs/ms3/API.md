# trade-matcher API

FastAPI service ([`src/trade-matcher/trade_matcher/api.py`](../../src/trade-matcher/trade_matcher/api.py)) deployed on Cloud Run as `trade-matcher-api`: public, scales to zero, 2 vCPU / 4 GiB. Interactive OpenAPI docs are at `<URL>/docs`.

- **Cloud Run:** `https://trade-matcher-api-64dmk7w5la-uc.a.run.app` (the URL is also printed by the ML workflow and by `gcloud run services describe trade-matcher-api --region us-central1 --format 'value(status.url)'`)
- **Local:** `docker compose up trade-matcher`, or `cd src/trade-matcher && uv run python cli.py serve`, then use `http://localhost:8080`

## Endpoints

| Method + path | Request | Response |
| --- | --- | --- |
| `GET /health` | none | `{"status": "ok" \| "loading" \| "degraded", "backend": "finetuned" \| "rules", "model_version": str \| null, "predictions_tickers": int, "error": str \| null}` |
| `GET /model` | none | The served model's `serving.json` + `metrics.json`: base model, W&B run path, dataset version, git SHA, and test metrics |
| `POST /match` | `{"asset_text": str (1-300 chars), "asset_type_code": "ST" \| ... \| null}` | `Match`: `{"ticker": str \| null, "asset_type": str \| null, "unsure": bool, "method": "explicit" \| "rules" \| "model", "model_version": str \| null, "confidence"?: float, "score"?: float}` |
| `POST /match/batch` | `{"items": [MatchRequest, ...]}` (1-100 items) | `[Match, ...]`. Model calls are batched. |
| `GET /trades/{ticker}` | Ticker in any case. Query params: `limit` (1-500, default 50), `include_unsure` (default true) | `{"ticker", "count", "predictions_version", "trades": [...]}`, newest first. Each trade has member, dates, amount, `days_to_disclose`, `filing_url`, `ticker`, `unsure`, `method` and `confidence`. |

The input is validated with Pydantic. Empty text, text over 300 characters, a missing field, or a bad type code returns **422**. While the container is starting up and the rule baseline hasn't loaded yet, `/match` returns **503** with "starting up, retry in a few seconds".

### How a row is matched

1. A ticker printed in parentheses, `(AAPL)`, is used as is: `method: "explicit"`, `unsure: false`.
2. An asset type that never has a ticker (Treasuries, bonds, crypto, private funds) returns `ticker: null`, `unsure: false`.
3. Otherwise the **fine-tuned model** answers (`method: "model"`). The answer is marked `unsure: true` if its confidence (mean token probability) is under the threshold (0.6), or if it names a ticker that isn't in the SEC's list.
4. If no model is loaded (still loading, or no promoted model yet), the rule baseline matches the company name against the SEC list (`method: "rules"`, always `unsure: true`).

Following MS1, an uncertain match is always flagged and never shown as fact. The web app marks these rows "(?)".

## Examples

```bash
URL=https://trade-matcher-api-64dmk7w5la-uc.a.run.app   # or http://localhost:8080

curl -s $URL/health
# {"status":"ok","backend":"finetuned","model_version":"tm-20261108-...","predictions_tickers":1430,"error":null}

curl -s -X POST $URL/match -H 'Content-Type: application/json' \
  -d '{"asset_text": "Microsoft Corporation - Common Stock", "asset_type_code": "ST"}'
# {"ticker":"MSFT","asset_type":"ST","unsure":false,"method":"model","model_version":"tm-...","confidence":0.97}

curl -s -X POST $URL/match -H 'Content-Type: application/json' \
  -d '{"asset_text": "US Treasury Bill 0% 12/31/2026", "asset_type_code": "GS"}'
# {"ticker":null,"asset_type":"GS","unsure":false,"method":"rules","model_version":null}

curl -s -X POST $URL/match/batch -H 'Content-Type: application/json' \
  -d '{"items": [{"asset_text": "NVIDIA Corporation (NVDA)"}, {"asset_text": "Kroger Company", "asset_type_code": "ST"}]}'

curl -s "$URL/trades/aapl?limit=2"
```

`src/trade-matcher/smoke_test.sh <URL>` runs the health, match and trades checks. CI runs it after every deploy, and its output goes on the workflow's Summary page.

## Tests

[`src/trade-matcher/tests/test_api.py`](../../src/trade-matcher/tests/test_api.py) uses FastAPI's `TestClient` with a fixture company list, so it needs no network. It covers:

- health and match responses
- every 422 case
- the 503 returned while starting up
- `/trades` being case-insensitive, sorted, limited and filtered
- exactly one structured log line per request
- the JSON log format, including the stack trace on errors

[`tests/test_model_train.py`](../../src/trade-matcher/tests/test_model_train.py) loads a model trained by the smoke run into the matcher and checks the explicit, rules and model paths end to end.
