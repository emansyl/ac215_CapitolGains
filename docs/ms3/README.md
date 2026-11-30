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
| Evidence: W&B run, deployed service responding | W&B project [capitolgains-trade-matcher](https://forge.coreweave.com/wandb/sreyach-harvard-university/capitolgains-trade-matcher). Screenshots: [W&B run trained on Vertex AI](evidence/wandb_vertex_run.jpg), [W&B rag-v1 charts](evidence/wandb_rag-v1_run.jpg), [GitHub Actions deploy](evidence/github_actions_ml_deploy.jpg). Vertex pipeline run record: [`vertex_pipeline_run.json`](evidence/vertex_pipeline_run.json). Live API serving the Vertex-trained int8 model, screenshot of curl calls and responses: [`live_api_curl_screenshot.jpg`](evidence/live_api_curl_screenshot.jpg) (text: [`live_api_int8_curl.txt`](evidence/live_api_int8_curl.txt); earlier float model: [`live_api_finetuned_curl.txt`](evidence/live_api_finetuned_curl.txt)) | [`evidence/`](evidence) |

### Changes since Milestone 2

- New containers:
  - `trade-matcher`: the model, training, eval and API
  - `ml-pipeline`: compiles and submits Vertex pipelines and jobs
- `data-collector` gained `pull_ptr_corpus.py`. It pulls every PTR for the years given (972 for 2025-26, 122 of them scanned) instead of the 100 newest that mention our 5 tickers, and writes a corpus snapshot ID like `manifest.json`.
- Scanned PTRs are now read by OCR (`extract.py`): Tesseract, after turning each page upright and erasing the form's table grid. 94 of the 122 scanned PTRs give 9,304 rows (20,509 in total, up from 11,205). On paper forms the transaction type and amount are tick boxes, which OCR can't read reliably, so OCR rows carry the asset name, owner and dates, leave type/amount empty, and are marked `ocr: true`. They get predictions (and show as "scanned" in the Congress tab) but are never used as training labels, so OCR noise can't leak into the model.
- The Ask box answers trade questions from the trade-matcher too. For a question like "Who in Congress sold Microsoft?", `server.js` gets every trade matched to the ticker from `GET /trades/{ticker}` (232 for MSFT, versus 15 in the MS2 list) and computes the stats in code: number of sales (or purchases, or all trades), date range, total amount (a range, since PTRs report brackets), the largest bracket and who traded in it, and the most active members. Code writes those as the first lines of the answer, and Gemma 1B adds what the passages say. We tried giving the stats to Gemma in `[F]` and letting it write the sentence, but it ignored them and answered from the passages, so the numbers are not left to the model. Before, it read the MS2 list from 100 PTRs and named one seller with the wrong date ([`RAG_EXAMPLE.md`](../RAG_EXAMPLE.md#example-1-congressional-trades)). If the trade-matcher is down or still loading, the Ask box falls back to the MS2 list. 10 new tests in [`server.test.js`](../../src/frontend-app/tests/server.test.js).
- The web app's Congress tab now lists every trade the model matched to the ticker, across all 972 PTRs, through `GET /api/trades/:ticker`. Uncertain matches are marked "(?)". The MS2 table is the fallback if the API is down.
- CI runs pytest for the two new services (98 Python tests in total) and builds the trade-matcher image. `ml.yml` deploys the API from `milestone3` and starts Vertex runs on request.
- `6_setup_ml.sh`, a one-time Owner step, sets up Vertex AI, the models bucket, IAM, the W&B secret, metrics, the dashboard and the alert.

## Reproduce a training run

1. **W&B:** `uv run wandb login` (the key is at https://wandb.ai/authorize). For Vertex jobs, `6_setup_ml.sh` stores the key in Secret Manager as `wandb-api-key`, and the container reads it through `--wandb-secret`. It is never an env var in the job spec.
2. **Data:** `cd src/data-collector && uv run python pull_ptr_corpus.py`, then run `extract` and `dataset` (see the [trade-matcher README](../../src/trade-matcher/README.md#steps-cli)). The dataset version (`457ec062c487` for the reported run) is logged with the run, and so is the corpus snapshot (`summary.json` → `corpus_snapshot`, for datasets built from now on). See [Data versions](#data-versions-identified-vs-preserved-reused-vs-refreshed).
3. **Locally:** `cd src/trade-matcher && uv run python cli.py train --config configs/qwen05b_lora.yaml`. Smoke run first: `--config configs/smoke.yaml`.
4. **On Vertex AI** (custom job, same container):
   ```bash
   cd src/ml-pipeline && uv sync
   gcloud auth application-default login
   uv run python run_vertex.py train --tag <image tag> --wait      # n1-standard-8; add --gpu for 1x NVIDIA L4
   ```
   Or from GitHub: set `what: train` in [`run_request.yaml`](../../src/ml-pipeline/run_request.yaml), bump `request_id`, and push to `milestone3`.
5. **Rerun exactly:** a W&B run's config holds the YAML, `base_revision`, `seed`, `git_sha`, `image_tag` and `dataset_version`. Check out the SHA, use the same image tag, and point `data_dir` at that run's `gs://capitolgains-512204-models/trade-matcher/pipeline/<run>/dataset`. Pipeline runs from before the `GIT_SHA` fix record `"local"`; their commits are listed under [Which code trained each model](#which-code-trained-each-model).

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

Each run writes to its own `pipeline/<run>/` folder, so nothing from an earlier run is overwritten. Caching is off for `pull-ptr-corpus`, `extract-trades`, `train` and `batch-predict`, because those must see new filings or produce a new model. `build-dataset` and `promote` could be cached, but their inputs include the run folder, so in practice every step runs every time.

## The production runs (2026-11-08 and 2026-11-09)

Both production models were trained by the Vertex AI pipeline, launched from GitHub Actions by pushing `run_request.yaml`. The first run, on 11-08, succeeded in all six steps in 1 h 54 min ([`vertex_pipeline_run.json`](evidence/vertex_pipeline_run.json)):

| Step | Minutes | Result |
| --- | --- | --- |
| pull-ptr-corpus | 15.0 | Corpus snapshot `2a4b26f5cfaf` written to the data bucket |
| extract-trades | 7.6 | `pipeline/tm-20261108-202831/trades.jsonl` |
| build-dataset | 4.6 | Dataset `90193f3f7f83`: 1,635 train / 216 val / 330 test |
| train | 79.6 | LoRA on an 8-vCPU worker, W&B run [`p4hbmkuo`](https://forge.coreweave.com/wandb/sreyach-harvard-university/capitolgains-trade-matcher/runs/p4hbmkuo) |
| promote | 3.2 | No production model existed yet, so it was promoted: `production.json` now points at `runs/tm-20261108-202831` |
| batch-predict | 3.6 | Every trade labeled: 1,316 tickers for the web app's Congress tab |

Test results: F1 **0.840**, sure coverage **90.6%** at **98.0%** sure accuracy, 9.7% wrong tickers. The rule baseline on the same rows scores F1 0.871, sure coverage 36%, accuracy 97.5% on those. This matches the laptop run (0.840 / 91% / 97.7%), so training reproduces across machines.

After the pipeline, the workflow rolled the API, and `/health` reported `"backend": "finetuned", "model_version": "tm-20261108-202831"`. One fix was needed: by default Cloud Run throttles CPU between requests, which stalled the model loading in the background thread. The service now runs with `--no-cpu-throttling` ([`3_deploy.sh`](../../src/deployment/3_deploy.sh)). It still scales to zero when idle.

**The model served now is the 11-09 run, `tm-20261109-161156`.** It reran the same pipeline after int8 serving was added (commit `af75132`), on the same dataset `90193f3f7f83`, and scored the same test F1 (0.840). `promote` moved `production.json` to it, so `/health` and `/model` report this version, with W&B run [`jni13x0a`](https://forge.coreweave.com/wandb/sreyach-harvard-university/capitolgains-trade-matcher/runs/jni13x0a) ([`live_api_int8_curl.txt`](evidence/live_api_int8_curl.txt)). Its GitHub Actions run shows as cancelled because it stopped waiting; the Vertex pipeline itself finished, since its batch predictions (`pipeline/tm-20261109-161156/trade_matches.jsonl`) are what the API serves.

### Which code trained each model

Both runs record `git_sha: "local"` and `image_tag: "local"` in W&B and `serving.json`, because the pipeline's train step did not pass those values to the container. (The standalone `run_vertex.py train` job always did.) This is fixed in [`pipeline.py`](../../src/ml-pipeline/pipeline.py): the train step now gets `GIT_SHA` and `IMAGE_TAG` from the image tag, and [`test_pipeline.py`](../../src/ml-pipeline/tests/test_pipeline.py) checks it. For the two runs before the fix, the code is the commit that launched them, which is also their image tag, since images are tagged with the commit's short SHA:

| Run | Launched from (= image tag) | W&B run | Dataset |
| --- | --- | --- | --- |
| `tm-20261108-202831` | `96cccf5` | `p4hbmkuo` | `90193f3f7f83` |
| `tm-20261109-161156` (served) | `af75132` | `jni13x0a` | `90193f3f7f83` |

To rerun the served model exactly: `git checkout af75132`, use the image `trade-matcher:af75132`, and set `data_dir` to `gs://capitolgains-512204-models/trade-matcher/pipeline/tm-20261109-161156/dataset` (step 5 of [Reproduce a training run](#reproduce-a-training-run)).

## Data versions: identified vs. preserved, reused vs. refreshed

This is the MS2 feedback point, stated precisely for what the code does now.

| Data | Identified by | Preserved? | Reused or refreshed |
| --- | --- | --- | --- |
| PTR PDFs (`raw/house/ptr-corpus/<year>/<DocID>.pdf`) | sha256 of each PDF, listed in the manifest | Yes. PDFs are only ever added, never deleted or overwritten. | **Reused** if the file is already in the bucket (not downloaded again). **Refreshed** every pipeline run: the House index is re-read and any new PTR for the configured years is downloaded. |
| Corpus snapshot (`corpus_manifest.json`) | `snapshot_id`: a hash of every listed file's ID and sha256 | Yes. The current manifest is overwritten each run, but a copy is kept at `manifests/<snapshot_id>.json`, so an older snapshot's exact file list can be read back. Its PDFs are still in the folder, since none are deleted. | Recomputed every run. The ID only changes if a file was added or changed. |
| Trades (`pipeline/<run>/trades.jsonl`) | The corpus snapshot it came from, stored on every row | Yes, one folder per run | Always re-extracted. With a manifest, `extract` reads exactly the PDFs it lists, so the snapshot ID describes the input. |
| Dataset (`pipeline/<run>/dataset/`) | `dataset_version`: a hash of the train/val/test files. `summary.json` also records `corpus_snapshot`. | Yes, one folder per run. Both IDs are in each W&B run's config. | Rebuilt every run. Same trades and seed give the same version. |
| Model (`runs/<run>/`) | W&B run, plus `serving.json` (dataset version, base revision, git SHA) | Yes. `production.json` only points at a run folder, so rollback means pointing it back. | A new one is trained each run and only served if `promote` passes. |

Only `staging/` and `pipeline-root/` (Vertex scratch files) are deleted after 30 days. Locally, `data/processed/trade-matcher/` is overwritten each time you run `dataset`, and the local corpus keeps its own `manifests/` copies.

## Isolating a failure: retrieval vs. selection

The trade-matcher has two parts. **Retrieval** is the SEC fuzzy match that builds the top-5 shortlist; it involves no model. **Selection** is the model, or the baseline, picking an answer. `evaluate.py` scores them separately on every run (logged to W&B as `test/shortlist_recall`, `test/pick_accuracy_listed` and so on; the `rules-baseline` run has them, and training runs from now on do too), so we know which part to fix before deciding to replace the model. On the 330-row test set ([`evidence/rag-v1_failure_breakdown.json`](evidence/rag-v1_failure_breakdown.json)):

| | Fine-tuned (rag-v1) | Rule baseline |
| --- | --- | --- |
| Retrieval: right ticker is on the shortlist | 85.5% of ticker rows | same shortlist |
| Selection: right answer when it's on the list | **97.8%** | 96.2% |
| Right answer when it's not on the list | 0% | 0% |
| Wrong answers caused by retrieval misses | 89% | 82% |
| Wrong answers caused by wrong picks | 11% | 18% |

So the model's lower F1 is not a selection problem. It picks better than the baseline when the answer is on the list. Almost all of its errors come from rows whose ticker is missing from the SEC list (OTC ADRs, renamed companies). There the model guesses a wrong ticker, while the baseline says nothing. The fix is retrieval: add OTC and historical symbols to the shortlist. A bigger model would not help. Every run reports this split, so it's a repeatable check, not a one-off analysis.

## Scanned PTRs: OCR

A scanned PTR is a paper form, usually printed sideways. Each page is turned upright by OCR'ing all four orientations at low resolution and keeping the one with the most confident words (Tesseract's own orientation guess had ~0.05 confidence on these forms). The table borders are then erased with a morphological opening, because they cut through every row and garbled dates (`04/16/25` read as `fowroas`). Rows are anchored on their dates: the asset name is the text on the same line, left of the first date, plus the line above when the date line only holds a name's ending (`INC, CMN CLASS A`). OCR misreads of owner codes (`oc`, `pc`, `bc` for DC) are mapped back; impossible dates (`2028`) become empty rather than wrong. The extract step runs one process per CPU, since OCR is ~10 s a page. Tests use synthetic word boxes, so they don't need Tesseract. On the 9,304 OCR rows, the rule matcher alone finds a ticker for 72%; the rest are mostly municipal bonds and funds without one, plus OCR noise, which the model flags as unsure.

## Serving a compressed model

The API serves the merged model with its weights stored as int8 (`model.py: quantize_int8`, torchao weight-only int8 on the Linear layers inside the transformer blocks; the tied embedding/output layer stays float). It's on by default (`MODEL_QUANTIZE=int8`; `none` turns it off) and `GET /model` reports `"quantization"`. Before switching, every option was scored on the same 330 test rows, CPU only ([`evidence/compression.json`](evidence/compression.json)):

| | Size | Test F1 | Wrong-ticker rate | Shown as fact / accuracy | 330 rows |
| --- | --- | --- | --- | --- | --- |
| Full precision (before) | 1,976 MB | 0.840 | 10.0% | 90.9% / 97.7% | 21 s |
| **int8 weights (shipped)** | **904 MB** | **0.842** | **9.7%** | **91.5% / 97.4%** | **24 s** |
| bf16 | 988 MB | 0.836 | 10.3% | 90.9% / 97.3% | 138 s |
| int8 weights + activations | 904–1,041 MB | 0.18–0.25 | 29–44% | 15–18% / 77–80% | 39 s |

Rejected: full int8 (activations too) collapses accuracy, because small Qwen models have large activation outliers that 8-bit activations can't hold; bf16 keeps accuracy but is 6.5× slower on CPUs without bf16 math. Weight-only int8 halves the model with no measurable accuracy change. The promote gate still scores the full-precision model; this table is why that's a fair stand-in for what's served.

## Next steps

- Hand-check 300 rows as an answer key, so we measure against verified labels and not only the tickers PTRs print.
- Close the gap on tickers outside the SEC list (OTC ADRs, renamed companies): add OTC symbols and past tickers to the shortlist, or rank candidates by a logprob instead of generating free text.
- Try Qwen2.5-1.5B and Gemma 3 1B through the same pipeline (one config change); int8 serving (above) keeps a 1.5B model near today's memory.
- Scale beyond 5 tickers. The Congress tab already uses all 972 PTRs; the 10-K side is next.
