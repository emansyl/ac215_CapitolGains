# Milestone 3: integration and deployment

MS3 adds the project's first trained model: the **trade-matcher**. It maps every row of every House trade report (PTR) to a ticker, or to NONE, and flags uncertain matches. Around it are:

- W&B experiment tracking
- serverless training on Vertex AI
- a Vertex AI pipeline from raw PDFs to batch predictions
- a FastAPI service on Cloud Run with structured logging and a monitoring dashboard
- a link into the web app's Congress tab

Code: [`src/trade-matcher`](../../src/trade-matcher), [`src/ml-pipeline`](../../src/ml-pipeline), [`src/data-collector/pull_ptr_corpus.py`](../../src/data-collector/pull_ptr_corpus.py), [`src/deployment/6_setup_ml.sh`](../../src/deployment/6_setup_ml.sh), [`.github/workflows/ml.yml`](../../.github/workflows/ml.yml).

## Requirements → where

| MS3 objective | What we built | Where |
| --- | --- | --- |
| 1. Training workflows: W&B, Vertex AI serverless training, multi-GPU if applicable | Every run logs to W&B: config, seed, git SHA, image tag, dataset version, library versions, loss/LR/throughput, val metrics, test metrics vs. the rule baseline, a predictions table, and the adapter as an artifact. Per-epoch checkpoints with `resume_from`. Vertex AI custom job (`run_vertex.py train`), 8 vCPU by default, `--gpu` for one L4. | [`train.py`](../../src/trade-matcher/trade_matcher/train.py), [`run_vertex.py`](../../src/ml-pipeline/run_vertex.py), [Training](#reproduce-a-training-run) |
| 2. Serverless deployment (Cloud Run) | `trade-matcher-api` on Cloud Run: public, scales to zero, 2 vCPU / 4 GiB. The base model is baked into the image, and the adapter and predictions load from GCS at startup. Deployed by GitHub Actions with keyless WIF. | [`ml.yml`](../../.github/workflows/ml.yml), [`3_deploy.sh`](../../src/deployment/3_deploy.sh), [Deploy](#deploy) |
| 3. ML workflow on Vertex AI Pipelines | KFP v2 pipeline, 6 container steps: `pull-ptr-corpus → extract-trades → build-dataset → train → promote → batch-predict`. Steps pass data only through GCS. `promote` swaps the served model in only if test F1 doesn't drop and wrong tickers don't rise. | [`pipeline.py`](../../src/ml-pipeline/pipeline.py), [Pipeline](#run-the-pipeline) |
| 4. Production monitoring | One JSON log line per request, read by Cloud Logging and Error Reporting. Log-based metrics for requests, unsure answers (the drift signal) and 5xx. A dashboard and an email alert. W&B for training, the Vertex console for pipelines. | [`MONITORING.md`](MONITORING.md) |
| 5. Working API + tests | `GET /health`, `GET /model`, `POST /match`, `POST /match/batch`, `GET /trades/{ticker}`, with OpenAPI docs at `/docs`. TestClient tests cover every 422 case, the 503 while starting up, and the log format. A smoke test runs after each deploy. | [`API.md`](API.md), [`test_api.py`](../../src/trade-matcher/tests/test_api.py) |
| Evidence: W&B run, deployed service responding | Screenshots | [`evidence/`](evidence) |

### Changes since Milestone 2

- New containers:
  - `trade-matcher`: the model, training, eval and API
  - `ml-pipeline`: compiles and submits Vertex pipelines and jobs
- `data-collector` gained `pull_ptr_corpus.py`. It pulls every PTR for the years given (972 for 2025-26, 122 of them scanned) instead of the 100 newest that mention our 5 tickers, and writes a corpus snapshot ID like `manifest.json`.
- The web app's Congress tab now lists every trade the model matched to the ticker, across all 972 PTRs, through `GET /api/trades/:ticker`. Uncertain matches are marked "(?)". The MS2 table is the fallback if the API is down.
- CI runs pytest for the two new services (90 Python tests in total) and builds the trade-matcher image. `ml.yml` deploys the API from `milestone3` and starts Vertex runs on request.
- `6_setup_ml.sh`, a one-time Owner step, sets up Vertex AI, the models bucket, IAM, the W&B secret, metrics, the dashboard and the alert.

## Reproduce a training run

1. **W&B:** `uv run wandb login` (the key is at https://wandb.ai/authorize). For Vertex jobs, `6_setup_ml.sh` stores the key in Secret Manager as `wandb-api-key`, and the container reads it through `--wandb-secret`. It is never an env var in the job spec.
2. **Data:** `cd src/data-collector && uv run python pull_ptr_corpus.py`, then run `extract` and `dataset` (see the [trade-matcher README](../../src/trade-matcher/README.md#steps-cli)). The dataset version (`457ec062c487` for the reported run) and the corpus snapshot are logged with the run.
3. **Locally:** `cd src/trade-matcher && uv run python cli.py train --config configs/qwen05b_lora.yaml`. Smoke run first: `--config configs/smoke.yaml`.
4. **On Vertex AI** (custom job, same container):
   ```bash
   cd src/ml-pipeline && uv sync
   gcloud auth application-default login
   uv run python run_vertex.py train --tag <image tag> --wait      # n1-standard-8; add --gpu for 1x NVIDIA L4
   ```
   Or from GitHub: set `what: train` in [`run_request.yaml`](../../src/ml-pipeline/run_request.yaml), bump `request_id`, and push to `milestone3`.
5. **Rerun exactly:** a W&B run's config holds the YAML, `base_revision`, `seed`, `git_sha`, `image_tag` and `dataset_version`. Check out the SHA, use the same image tag, and point `data_dir` at that run's `gs://capitolgains-512204-models/trade-matcher/pipeline/<run>/dataset`.

**Multi-GPU:** not needed. LoRA on a 0.5B model trains 2.2M parameters in ~4 minutes on one laptop GPU, and the whole model fits in 2 GB. The Vertex job takes `--gpu`, and `accelerate` is installed for data-parallel runs if we move to a larger base model.

## Deploy

| Setting | Value |
| --- | --- |
| Service | `trade-matcher-api`, region `us-central1`, runs as `capitolgains-runtime@` |
| Image | `us-central1-docker.pkg.dev/capitolgains-512204/capitolgains/trade-matcher:<git sha>` |
| Resources | 2 vCPU, 4 GiB, `--cpu-boost`, concurrency 8, 0 to 2 instances, public |
| Env | `MODEL_URI` (pointer `gs://…-models/trade-matcher/production.json`), `PREDICTIONS_URI` (`…/predictions/latest.txt`), `MATCHER_BACKEND=finetuned` |
| Secrets | `SEC_USER_AGENT` from Secret Manager |

- **Redeploy:** push to `milestone3`, or merge to `main` (`deploy.yml` deploys every service). By hand: `cd src/deployment && SERVICES_OVERRIDE=trade-matcher ./2_build_images.sh && TAG=<tag> ./3_deploy.sh`.
- **New model, same code:** run the pipeline. The workflow rolls a new revision so the API loads the new `production.json`.
- **Rollback:** `gcloud run services update-traffic trade-matcher-api --to-revisions <previous>=100`. For the model alone, point `production.json` back at the previous run folder.

## Run the pipeline

```bash
# One-time (Owner): Vertex AI API, models bucket, IAM, W&B secret, metrics/dashboard/alert
cd src/deployment && WANDB_API_KEY=... ALERT_EMAIL=team@... ./6_setup_ml.sh

# From GitHub (no local gcloud): edit src/ml-pipeline/run_request.yaml -> what: pipeline, bump request_id, push.
# From a laptop:
cd src/ml-pipeline && uv run python run_vertex.py pipeline --tag <image tag> --epochs 2 --wait
```

Bucket layout:

- `gs://capitolgains-512204-data/raw/house/ptr-corpus/`: PDFs plus `corpus_manifest.json`
- `gs://capitolgains-512204-models/trade-matcher/pipeline/<run>/`: trades, dataset, predictions
- `…/runs/<run>/`: adapter, `metrics.json`, `serving.json`, checkpoints
- `…/production.json`: the served model
- `…/predictions/latest.txt`

Each step can be rerun from the Vertex console, and steps with unchanged inputs come from the cache.

## Next steps

- Hand-check 300 rows as an answer key, so we measure against verified labels and not only the tickers PTRs print. Scanned PTRs need OCR first: 122 of the 972 PTRs.
- Close the gap on tickers outside the SEC list (OTC ADRs, renamed companies): add OTC symbols and past tickers to the shortlist, or rank candidates by a logprob instead of generating free text.
- Try Qwen2.5-1.5B and Gemma 3 1B through the same pipeline (one config change), and quantize the winner for faster CPU serving.
- Scale beyond 5 tickers. The Congress tab already uses all 972 PTRs; the 10-K side is next.
