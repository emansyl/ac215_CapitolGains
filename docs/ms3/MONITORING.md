# Monitoring

| What | Where | Why |
| --- | --- | --- |
| Every API request | **Cloud Logging**: one JSON line per request with `endpoint`, `http_method`, `status`, `latency_ms`, `backend`, and for `/match` also `ticker`, `unsure` and `match_method` ([`logging_setup.py`](../../src/trade-matcher/trade_matcher/logging_setup.py)). Cloud Run sends stdout to Cloud Logging, which parses each line into `jsonPayload`. | Debugging, and the source of the log-based metrics below |
| Errors | **Error Reporting** groups ERROR entries that carry a `stack_trace` automatically. Any unhandled exception in a route is logged that way and returns a 500. | See crashes without reading logs |
| Requests, unsure answers, 5xx | **Log-based metrics** `trade_matcher_requests`, `trade_matcher_unsure`, `trade_matcher_errors` (created by [`6_setup_ml.sh`](../../src/deployment/6_setup_ml.sh)) | The unsure rate (unsure ÷ requests) is the drift signal MS1 called for. If new filings use asset names the model hasn't seen, it rises before accuracy visibly drops. |
| Latency, instances, memory | Cloud Run's built-in metrics | Cold starts (instances going 0 -> 1) and the model's ~2 GB of RAM |
| Dashboard | **Cloud Monitoring**, "CapitolGains trade-matcher" ([`dashboard.json`](../../src/trade-matcher/monitoring/dashboard.json)): requests/min, p50 and p95 latency, unsure/min, 5xx/min, instance count, memory | One page for the service |
| Alert | 5xx rate above 0.1/s for 5 minutes emails the team ([`alert_5xx.json`](../../src/trade-matcher/monitoring/alert_5xx.json)). Set `ALERT_EMAIL` when running `6_setup_ml.sh`. | Find out before a TF demo does |
| Training runs | **Weights & Biases**, project `capitolgains-trade-matcher`: loss, learning rate, throughput, validation metrics, final test metrics vs. the rule baseline, a predictions table, and the adapter artifact | Compare runs and reproduce one |
| Pipeline runs | **Vertex AI Pipelines** console: each step's status, logs, inputs and outputs. The `promote` step logs whether it promoted the new model or kept the current one, and why. | See which step failed and rerun just that step |
| Deploys | The GitHub Actions run's Summary page: the smoke test output after each deploy | See what's live |

## Reading the logs

```bash
# Last 20 errors from the API
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="trade-matcher-api" AND severity>=ERROR' \
  --limit 20 --format json

# /match answers flagged unsure today, with what was asked
gcloud logging read 'resource.labels.service_name="trade-matcher-api" AND jsonPayload.endpoint="/match" AND jsonPayload.unsure=true' \
  --freshness 1d --format 'table(timestamp, jsonPayload.ticker, jsonPayload.match_method)'

# Slow requests (over 2 s): usually a cold start loading the model
gcloud logging read 'resource.labels.service_name="trade-matcher-api" AND jsonPayload.latency_ms>2000' --limit 10

# A Vertex AI training job's logs (job ID from the workflow summary or the console)
gcloud logging read 'resource.type="ml_job" AND resource.labels.job_id="<JOB_ID>"' --limit 50
```

In the console:

- Logs Explorer: **Logging → Logs Explorer**, filter `resource.labels.service_name="trade-matcher-api"`
- Dashboard: **Monitoring → Dashboards → CapitolGains trade-matcher**
- Pipelines: **Vertex AI → Pipelines → Runs**
- Training jobs: **Vertex AI → Training → Custom jobs**
- W&B: [forge.coreweave.com/wandb/sreyach-harvard-university/capitolgains-trade-matcher](https://forge.coreweave.com/wandb/sreyach-harvard-university/capitolgains-trade-matcher)

## What the unsure rate means

During training, the share of test answers flagged unsure is logged as `test/unsure_rate`. In production, `trade_matcher_unsure / trade_matcher_requests` on the `/match` endpoint is the same quantity. A big gap between the two means production inputs no longer look like the training data. The fix is to rerun the pipeline, which pulls the new filings, rebuilds the dataset and retrains. The `promote` step only swaps the model in if test F1 doesn't drop and wrong tickers don't rise.
