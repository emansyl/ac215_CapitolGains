# Trade Matcher Model + API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Train a small model that reads a House trade (PTR) row and returns its ticker, run it in a Vertex AI pipeline that saves predictions for every trade, and serve those predictions and a live `/match` endpoint from one FastAPI service on Cloud Run, with W&B tracking, Cloud Logging monitoring, and tests.

**Architecture:** A Vertex AI pipeline turns PTR PDFs into trade rows, labels a sample with Gemini, fine-tunes Gemma 3 1B with LoRA on a GPU, evaluates it against a hand-checked answer key, and, if it beats the current model, publishes the quantized weights and a predictions file to Cloud Storage. One FastAPI service on Cloud Run loads both at startup: `GET /trades/{ticker}` reads saved predictions, `POST /match` runs the model live. Model weights never go in git; they live in a Cloud Storage bucket, tracked by W&B artifacts.

**Tech Stack:** Python 3.12, uv, FastAPI, Hugging Face transformers + PEFT + TRL, llama.cpp / llama-cpp-python (quantized serving), Gemini on Vertex AI (`google-genai`), Vertex AI Custom Training + Pipelines (KFP v2), Weights & Biases, DVC (GCS remote), Tesseract OCR, Cloud Run, Cloud Logging/Monitoring, pytest.

**Spec:** `CapitolGains.pdf` (MS1: Model, Success, Milestones sections) + the MS3 requirements (training workflows, serverless deployment, Vertex pipeline, monitoring, working API), simplified per team decision: **one** FastAPI service, predictions computed in batch by the pipeline.

## Global Constraints

- One FastAPI service on Cloud Run (`services/api/`). No separate model-serving service, no Cloud SQL in this plan.
- Every container has its own `pyproject.toml` + `uv.lock` (course requirement), Python 3.12, `uv` pinned to `0.11.29` in Dockerfiles.
- **No model weights, datasets, or secrets in git.** Weights → `gs://<PROJECT>-models/`, data/labels → DVC remote `gs://<PROJECT>-data/dvc/`, secrets → Secret Manager / local `.env`.
- Gemini is called through Vertex AI with a service account (no Gemini API key).
- Region: `us-central1` for everything (Vertex GPUs, Cloud Run, buckets).
- Base model: `google/gemma-3-1b-it`. Only move to 4B if 1B misses the MS1 target.
- MS1 success target: fine-tuned model within **3 F1 points** of Gemini on the answer key, at **under 10%** of Gemini's cost per 1,000 trades, and better than the rule matcher on hard cases.
- Uncertain matches are flagged (`unsure: true`), never presented as fact (MS1).
- Keep scripts short and readable, one job per file, comments explaining non-obvious choices (team preference).

## Review Focus

1. **Asset rows with no listed company** (Treasury bills, municipal bonds, mutual funds, crypto, private LLCs): expect `ticker: null`, the right `asset_type`, never a confidently wrong ticker. Test owned by Task 3 (rules) and Task 5 (eval counts these correctly).
2. **Same asset text in training data and the answer key** (Apple appears hundreds of times): expect splits deduplicated on normalized asset text so the answer key score isn't inflated. Test owned by Task 6.
3. **Scanned PTRs with noisy OCR text**: expect rows marked `ocr: true` and the matcher returning `unsure: true` rather than a guess when text is garbled. Test owned by Task 2 and Task 3.
4. **Parenthesized text that isn't a ticker** (`(Partial)`, `(SP)`, `(DC)`, `(Owner: JT)`) and **dot tickers** (`BRK.B`, `BF.B`): expect the first ignored and the second matched. Test owned by Task 3.
5. **Cloud Run cold start while the model downloads**: expect `/health` to report `loading` and `/match` to return 503 with a clear message until the model is ready, not a crash or timeout. Test owned by Task 9.

---

## Model weights and data: where they live

| What | Where | Versioned by | Why not git |
|---|---|---|---|
| Base model (Gemma 3 1B) | Hugging Face Hub, downloaded by the training job (cached in `gs://<PROJECT>-models/base/`) | HF revision hash in the training config | ~2 GB, license-gated |
| LoRA adapter (training output) | `gs://<PROJECT>-models/matcher/<run_id>/adapter/` | W&B artifact `trade-matcher-adapter:vN` (reference to GCS, no copy) | 10s of MB, one per run |
| Quantized model (served) | `gs://<PROJECT>-models/matcher/<run_id>/model-q4.gguf` | W&B artifact `trade-matcher-gguf:vN`, alias `production` on the one the API serves | ~0.8 GB |
| Pointer the API reads | `models/production.yaml` in git: GCS URI + W&B version + eval scores | git | Tiny text file; this is the only model file in git |
| PTR PDFs, extracted trades, Gemini labels, answer key | `data/` locally, pushed to `gs://<PROJECT>-data/dvc/` | DVC (`.dvc` files in git) | Thousands of PDFs; reproducible training needs exact data versions |
| Predictions for every trade | `gs://<PROJECT>-models/matcher/<run_id>/trade_matches.jsonl` | Same run ID as the model | Regenerated each pipeline run |

"Promoting" a model = pipeline moves the W&B `production` alias and rewrites `models/production.yaml`. Rolling back = point the alias at the previous version and redeploy.

## File structure

```
infra/
  setup_gcp.sh              one-time GCP setup: APIs, buckets, Artifact Registry, service accounts, budget
  monitoring/dashboard.json Cloud Monitoring dashboard
  monitoring/alerts.yaml    5xx alert policy
models/production.yaml      pointer to the served model (GCS URI, W&B version, scores)
docs/
  plans/                    this plan
  API.md                    endpoints, schemas, curl examples
  DEPLOY.md                 deploy + redeploy steps
  MONITORING.md             what is monitored, how to read logs/dashboards
  TRAINING.md               how to reproduce a training run
services/
  trades/                   container: PDF -> trade rows (+ OCR)
    extract.py
    tests/
  matcher/                  shared library (installed into train, pipeline, api)
    rules.py                rule-based baseline
    schema.py               Match / Trade dataclasses, asset type codes
    prompt.py               one prompt format shared by Gemini labeling, training, serving
    evaluate.py             F1 / hard-case F1 / cost metrics
    tests/
  labeling/                 container: Gemini labels + answer-key sheet tools
    gemini_label.py
    review_sheet.py
    tests/
  train/                    container: LoRA fine-tune, quantize, W&B logging
    train.py
    quantize.py
    configs/gemma3_1b_lora.yaml
    tests/
  pipeline/                 Vertex AI pipeline definition (KFP v2)
    pipeline.py
    tests/
  api/                      container: FastAPI on Cloud Run
    main.py
    backends.py             rules / gemini / finetuned matcher backends
    predictions.py          loads trade_matches.jsonl
    logging_setup.py        JSON logs for Cloud Logging
    cloudbuild.yaml
    tests/
scripts/
  pull_data.py              (modified) add all PTR years since 2020
  deploy_api.sh
  smoke_test.sh
```

`services/matcher/` is a plain Python package (its own `pyproject.toml`) that other services depend on with a uv path dependency, so the rules, prompt format, and metrics are written once.

---

## Phase 0: Cloud foundation

### Task 0: GCP project, buckets, and DVC

**Files:**
- Create: `infra/setup_gcp.sh`, `docs/DEPLOY.md` (setup section), `.dvc/config`, `models/production.yaml` (empty template)
- Modify: `.gitignore` (add `*.gguf`, `*.safetensors`, `*.bin`, `wandb/`), `README.md` (cloud setup link)

**Interfaces:**
- Produces: env vars used by every later task: `GCP_PROJECT`, `GCP_REGION=us-central1`, `DATA_BUCKET=gs://$GCP_PROJECT-data`, `MODEL_BUCKET=gs://$GCP_PROJECT-models`, Artifact Registry repo `us-central1-docker.pkg.dev/$GCP_PROJECT/capitolgains`, service accounts `pipeline-sa@` and `api-sa@`.

- [ ] **Step 1:** Write `infra/setup_gcp.sh` (idempotent; every create guarded by a `describe || create`):
  - enable APIs: `aiplatform`, `run`, `artifactregistry`, `cloudbuild`, `storage`, `secretmanager`, `logging`, `monitoring`
  - create buckets `$GCP_PROJECT-data`, `$GCP_PROJECT-models` (uniform access, region `us-central1`)
  - create Artifact Registry Docker repo `capitolgains`
  - create `pipeline-sa` (roles: `aiplatform.user`, `storage.objectAdmin` on both buckets, `secretmanager.secretAccessor`) and `api-sa` (roles: `storage.objectViewer` on models bucket, `aiplatform.user` for Gemini, `logging.logWriter`)
  - create secrets `wandb-api-key`, `hf-token`, `sec-user-agent` (values added by a human, not the script)
  - create a budget alert at the amount the team picks
- [ ] **Step 2:** Run it twice. Expected: second run makes no changes and exits 0.
- [ ] **Step 3:** `uv add --dev "dvc[gs]"` at repo root; `dvc init`; `dvc remote add -d gcs $DATA_BUCKET/dvc`. Track `data/raw/house` with `dvc add`. `dvc push`, then on a fresh clone `dvc pull` restores the files. (This replaces the local "skip if data exists" logic later; see TODO.md.)
- [ ] **Step 4:** Commit: `chore: GCP setup script, DVC remote, model storage layout`.

---

## Phase 1: Trade data, baseline, labels, answer key

### Task 1: Pull all PTRs since 2020

**Files:**
- Modify: `scripts/pull_data.py` (`pull_house_ptrs`)

**Interfaces:**
- Produces: `data/raw/house/ptr-pdfs/<year>/<DocID>.pdf` for **every** PTR 2020–present, plus `<year>FD.xml` per year. (Today only the newest 100 that mention our 5 tickers are kept; the model needs all of them.)

- [ ] **Step 1:** Change `pull_house_ptrs` to loop `range(2020, this_year + 1)`, save every PTR PDF (not just ticker matches), skip PDFs already on disk. Keep the 5-ticker filter as a separate log line only.
- [ ] **Step 2:** Run `REFRESH=1 uv run scripts/pull_data.py`. Expected: one log line per PDF, a few thousand PDFs, a few hundred MB.
- [ ] **Step 3:** `dvc add data/raw/house && dvc push`. Commit the `.dvc` file: `feat: pull all House PTRs since 2020`.

### Task 2: Extract trade rows from PTR PDFs (with OCR)

**Files:**
- Create: `services/trades/extract.py`, `services/trades/pyproject.toml`, `services/trades/Dockerfile` (adds `tesseract-ocr` apt package), `services/trades/tests/test_extract.py`, `services/trades/tests/fixtures/` (3 small public PTR PDFs: 2 electronic, 1 scanned)
- Create: `services/matcher/schema.py`

**Interfaces:**
- Produces (`services/matcher/schema.py`):
  - `@dataclass Trade: doc_id: str, member: str, district: str, owner: str | None, asset_text: str, asset_type_code: str | None, txn_type: str ("P"|"S"|"S (partial)"|"E"), trade_date: date | None, notification_date: date | None, amount_range: str | None, ocr: bool, filing_url: str`
  - `ASSET_TYPE_CODES: dict[str, str]` (`"ST": "stock"`, `"OP": "option"`, `"GS": "government security"`, `"MF": "mutual fund"`, `"CS": "corporate security"`, `"EF": "exchange traded fund"`, ...; full list from the House reference page)
- Produces (`extract.py`): `extract_trades(pdf_path: Path, index_row: dict) -> list[Trade]`; CLI writes `data/processed/trades.jsonl` (one `Trade` per line).

- [ ] **Step 1: Failing tests** (`test_extract.py`):
  - electronic fixture `20035487.pdf` → exactly 1 trade: `asset_text` contains `NVIDIA Corporation - Common Stock (NVDA)`, `asset_type_code == "ST"`, `txn_type == "S (partial)"`, `trade_date == 2026-08-31`, `notification_date == 2026-09-14`, `amount_range == "$1,001 - $15,000"`, `ocr is False`
  - multi-trade electronic fixture (e.g. `20035190.pdf`) → trade count equals the number of rows in the PDF (count by hand once, hardcode it); every row has a non-empty `asset_text`
  - a trade row that wraps across 3 text lines is rejoined into one `asset_text`
  - scanned fixture (e.g. `9116376.pdf`) → `ocr is True` and at least one trade with non-empty `asset_text`; dates may be `None` (OCR is allowed to miss fields, never to crash)
  - a PDF with no text and no OCR output → returns `[]` and logs a warning
- [ ] **Step 2:** Run `uv run pytest services/trades/tests -v`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement. Electronic PTRs: split the text layer into rows by the owner-code/asset-start pattern and the trailing amount pattern (`$X - $Y` or `Over $X`): a row starts at an owner code (`SP`, `DC`, `JT`) or asset name and ends at the first amount after the dates, so lines in between are joined. Scanned PTRs: render each page with PyMuPDF at 300 DPI → `pytesseract.image_to_string` → same row parser, set `ocr=True`.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Run on all PDFs: `uv run python extract.py`. Expected log: total trades (thousands), count and % from OCR. `dvc add data/processed/trades.jsonl && dvc push`.
- [ ] **Step 6:** Commit: `feat: extract trade rows from House PTR PDFs with OCR fallback`.

### Task 3: Rule-based matcher (baseline)

**Files:**
- Create: `services/matcher/rules.py`, `services/matcher/pyproject.toml` (deps: `rapidfuzz`), `services/matcher/tests/test_rules.py`

**Interfaces:**
- Consumes: `Trade`, `ASSET_TYPE_CODES` (Task 2); SEC ticker file `https://www.sec.gov/files/company_tickers.json` cached at `data/raw/sec/company_tickers.json`.
- Produces (`schema.py`): `@dataclass Match: ticker: str | None, asset_type: str, unsure: bool, method: str ("rules"|"gemini"|"finetuned"), model_version: str`
- Produces (`rules.py`): `match_rules(asset_text: str, asset_type_code: str | None = None) -> Match`

- [ ] **Step 1: Failing tests** (table-driven, each row `asset_text → expected ticker, unsure`):

  | asset_text | ticker | unsure |
  |---|---|---|
  | `SP Apple Inc. - Common Stock (AAPL) [ST]` | `AAPL` | False |
  | `Berkshire Hathaway Inc. New Class B (BRK.B) [ST]` | `BRK.B` | False |
  | `NVIDIA Corporation - Common Stock (NVDA) [ST] S (partial)` | `NVDA` | False |
  | `SP Microsoft Corp (Owner: JT)` (no ticker, name match) | `MSFT` | True |
  | `US Treasury Bill 0% 12/31/2026 [GS]` | None | False |
  | `Vanguard Total Stock Market Index Admiral [MF]` | None | True |
  | `Acme Holdings LLC (private)` | None | True |
  | `A pple lnc. - Comm0n Stock` (OCR noise, no ticker) | None or `AAPL` | True |
  | `(Partial) (SP) (DC)` | None | True |
  | `""` (empty) | None | True |

  Plus: a ticker in parentheses that is **not** in the SEC file (e.g. `(XYZQQ)`) → `ticker="XYZQQ"`, `unsure=True`.
- [ ] **Step 2:** Run `uv run pytest services/matcher/tests/test_rules.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implement: regex `\(([A-Z]{1,5}(?:\.[A-Z])?)\)` excluding a stop list (`SP, DC, JT, OWNER, PARTIAL`); non-equity asset codes (`GS`, `MF`, municipal) → `ticker=None`; otherwise `rapidfuzz.process.extractOne` against SEC company names, score ≥ 90 → ticker with `unsure=True` (name matches are never certain), else `None, unsure=True`.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: rule-based trade-to-ticker matcher`.

### Task 4: Gemini labeler

**Files:**
- Create: `services/matcher/prompt.py`, `services/labeling/gemini_label.py`, `services/labeling/pyproject.toml`, `services/labeling/tests/test_gemini_label.py`

**Interfaces:**
- Consumes: `trades.jsonl` (Task 2), `match_rules` (Task 3).
- Produces (`prompt.py`): `build_prompt(asset_text: str) -> str` and `parse_output(text: str) -> Match` (one prompt format for labeling, training, and serving; output is JSON `{"ticker": str|null, "asset_type": str, "unsure": bool}`).
- Produces (`gemini_label.py`): `label_trades(trades: list[Trade], n: int, seed: int) -> list[dict]`; writes `data/labels/gemini_v1.jsonl` rows `{asset_text, asset_type_code, gemini: Match, rules: Match, hard: bool}`.
- Defines **hard case**: rules returned `unsure=True` **or** no ticker in parentheses **or** `ocr=True` **or** non-stock asset type.

- [ ] **Step 1: Failing tests** (Gemini client mocked; no network in tests):
  - `parse_output('{"ticker":"aapl","asset_type":"stock","unsure":false}')` → ticker upper-cased `AAPL`
  - `parse_output("not json")` → `Match(ticker=None, unsure=True, ...)` (never raises)
  - sampling: 3,000 requested from 10,000 trades → exactly 3,000 rows, ≥ 40% hard cases, deterministic for the same `seed`
  - cache: labeling the same `asset_text` twice calls the mocked client once
  - a 429 from the client is retried with backoff (mock fails twice then succeeds → 1 row, 3 calls)
- [ ] **Step 2:** Run tests. Expected: FAIL.
- [ ] **Step 3:** Implement with `google-genai` (`Client(vertexai=True, project=..., location="us-central1")`), structured JSON output via `response_schema`, model name pinned in a constant (current Gemini Flash version). Cache in `data/labels/cache.jsonl` keyed by SHA-256 of normalized `asset_text`. Log token counts (needed for the cost metric).
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Run for real on 3,000 trades. Expected log: rows labeled, total input/output tokens, $ cost. `dvc add data/labels && dvc push`.
- [ ] **Step 6:** Commit: `feat: Gemini trade labeler with caching and hard-case sampling`.

### Task 5: Answer key (300 hand-checked trades) and evaluation metrics

**Files:**
- Create: `services/labeling/review_sheet.py`, `services/matcher/evaluate.py`, `services/matcher/tests/test_evaluate.py`, `data/labels/answer_key.csv` (via DVC)

**Interfaces:**
- Consumes: `gemini_v1.jsonl` (Task 4).
- Produces (`evaluate.py`):
  - `evaluate(predict: Callable[[str], Match], gold: list[dict]) -> dict` with keys `f1, precision, recall, f1_hard, unsure_rate, n, n_hard, latency_ms_p50`
  - **F1 definition:** per trade, prediction = ticker or None (an `unsure` answer counts as its ticker, but is also counted in `unsure_rate`). Correct = predicted ticker == gold ticker (both None counts as correct but is excluded from F1). Precision = correct non-null / predicted non-null; recall = correct non-null / gold non-null.
- Produces: `answer_key.csv` columns `asset_text, asset_type_code, gold_ticker, gold_asset_type, hard, checked_by, notes`.

- [ ] **Step 1: Failing tests** for `evaluate` on a 6-row toy gold set: perfect predictor → f1 1.0; predictor returning None everywhere → recall 0, f1 0; wrong ticker on a row counts against both precision and recall; `f1_hard` only uses rows with `hard=True`.
- [ ] **Step 2:** Run tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** `review_sheet.py export` picks 300 rows (≥ 200 hard), writes a CSV with Gemini's and rules' answers pre-filled; the team checks it in a shared Google Sheet; `review_sheet.py import` validates the filled CSV (every row has `gold_ticker` or explicit `NONE`, and `checked_by`) and writes `answer_key.csv`.
- [ ] **Step 6:** Human step: team hand-checks 300 rows (≈ 60 each). `dvc add data/labels/answer_key.csv && dvc push`.
- [ ] **Step 7:** Score rules and Gemini on the answer key; log both to W&B as baseline runs (`job_type="baseline"`). Commit: `feat: answer key tooling and evaluation metrics`.

---

## Phase 2: Training (W&B + Vertex AI)

### Task 6: LoRA fine-tuning script with W&B tracking

**Files:**
- Create: `services/train/train.py`, `services/train/configs/gemma3_1b_lora.yaml`, `services/train/pyproject.toml`, `services/train/Dockerfile` (CUDA PyTorch base image), `services/train/tests/test_train.py`, `docs/TRAINING.md`

**Interfaces:**
- Consumes: `gemini_v1.jsonl`, `answer_key.csv`, `build_prompt`/`parse_output`, `evaluate`.
- Produces: `train(config_path: str) -> str` returning a run ID; writes `$MODEL_BUCKET/matcher/<run_id>/adapter/`; W&B run with config, `git_sha`, DVC data hashes, train/val loss, final `evaluate()` metrics on the answer key; W&B reference artifact `trade-matcher-adapter`.
- Config keys: `base_model, base_revision, lora_r, lora_alpha, lora_dropout, target_modules, lr, epochs, batch_size, max_seq_len, seed, train_data, answer_key, output_uri`.

- [ ] **Step 1: Failing tests:**
  - `make_splits(labels, answer_key, seed)`: no normalized `asset_text` appears in both train and answer key (leakage check from Review Focus #2); train/val is 90/10 of the rest; same seed → same split.
  - `format_example(row)` produces `build_prompt(asset_text)` + the JSON answer, and `parse_output` of that answer round-trips to the label.
  - smoke run: `train("configs/smoke.yaml")` with `google/gemma-3-270m`, 8 examples, `max_steps: 2`, on CPU, W&B in `offline` mode → finishes, writes an adapter directory.
- [ ] **Step 2:** Run tests. Expected: FAIL. **Step 3:** Implement with TRL `SFTTrainer` + PEFT `LoraConfig`; set all seeds; log `torch`, `transformers`, `peft` versions to W&B config. **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** `docs/TRAINING.md`: how to rerun any W&B run exactly (config file + image tag + `dvc checkout` of the data hashes logged in the run).
- [ ] **Step 6:** Commit: `feat: LoRA fine-tuning script with W&B tracking`.

### Task 7: Run training on Vertex AI, evaluate, quantize

**Files:**
- Create: `services/train/submit_vertex.py`, `services/train/quantize.py`, `services/train/tests/test_quantize.py`
- Modify: `models/production.yaml`

**Interfaces:**
- Consumes: training image in Artifact Registry, `train()` (Task 6).
- Produces: `submit(config_path, machine="g2-standard-8", accelerator="NVIDIA_L4", count=1) -> job_name`; `quantize(adapter_uri, base_model, out_uri, method="Q4_K_M") -> str` (GGUF URI); W&B artifact `trade-matcher-gguf:vN`.

- [ ] **Step 1: Failing test** for `quantize` with the 270M smoke adapter: output file exists, loads with `llama_cpp.Llama`, and `parse_output(model(build_prompt("SP Apple Inc. - Common Stock (AAPL) [ST]")))` returns a `Match` without raising.
- [ ] **Step 2:** Run. FAIL. **Step 3:** Implement: merge adapter into base (PEFT `merge_and_unload`), convert with llama.cpp `convert_hf_to_gguf.py`, quantize with `llama-quantize Q4_K_M`, upload to GCS, log artifact. **Step 4:** Run. PASS.
- [ ] **Step 5:** Build + push the training image with Cloud Build; `uv run submit_vertex.py configs/gemma3_1b_lora.yaml`. Expected: job succeeds in Vertex console; W&B run shows loss curves and answer-key metrics.
- [ ] **Step 6:** Compare in W&B: rules vs Gemini vs fine-tuned (F1, hard-case F1, cost per 1,000 trades). If within 3 F1 of Gemini, write `models/production.yaml` (`gguf_uri`, `wandb_artifact`, `f1`, `f1_hard`, `trained_at`) and set the W&B `production` alias.
- [ ] **Step 7:** Commit: `feat: Vertex training job and GGUF quantization; first production model`.
- [ ] **Optional (multi-GPU):** add `configs/gemma3_1b_lora_2gpu.yaml` using `accelerate` with 2× L4. Only if time allows; document as "not needed for a 1B model" otherwise.

---

## Phase 3: Vertex AI pipeline

### Task 8: End-to-end Vertex AI pipeline with batch predictions

**Files:**
- Create: `services/pipeline/pipeline.py`, `services/pipeline/pyproject.toml`, `services/pipeline/tests/test_pipeline.py`, `services/pipeline/run.py`

**Interfaces:**
- Consumes: images for `trades`, `labeling`, `train` (Tasks 2, 4, 6–7).
- Produces: compiled `pipeline.json`; per run: `$MODEL_BUCKET/matcher/<run_id>/trade_matches.jsonl` with rows `{doc_id, member, district, trade_date, notification_date, days_to_disclose, txn_type, amount_range, asset_text, ticker, asset_type, unsure, method, model_version, filing_url}`.

Pipeline steps (each a container component):
`pull_ptrs → extract_trades → label_new_trades (uses cache, only new rows) → train (GPU custom job) → evaluate → promote_if_better → batch_predict`

- `promote_if_better`: compares new F1 to `models/production.yaml`; moves the W&B alias only if new F1 ≥ current F1 (MS1 "safe retraining"). Otherwise logs "kept current model".
- `batch_predict`: runs the **production** model (new or kept) over all trades, writes `trade_matches.jsonl`, updates a `latest` pointer `gs://<PROJECT>-models/matcher/latest_predictions.txt`.

- [ ] **Step 1: Failing tests:** pipeline compiles to JSON without errors; compiled spec contains the 7 step names in order; `promote_if_better(new_f1=0.80, current_f1=0.85)` returns `False` and `(0.86, 0.85)` returns `True`; `days_to_disclose` = `notification_date − trade_date` in days, `None` if either is missing.
- [ ] **Step 2:** Run. FAIL. **Step 3:** Implement with KFP v2 + `google-cloud-pipeline-components` (`create_custom_training_job_from_component` for the GPU step). **Step 4:** Run. PASS.
- [ ] **Step 5:** `uv run run.py` submits to Vertex AI Pipelines. Expected: all 7 steps green in the console; `trade_matches.jsonl` written. Screenshot the run graph for the MS3 report.
- [ ] **Step 6:** Commit: `feat: Vertex AI pipeline from PTR PDFs to batch trade predictions`.

---

## Phase 4: API

### Task 9: FastAPI service

**Files:**
- Create: `services/api/main.py`, `services/api/backends.py`, `services/api/predictions.py`, `services/api/pyproject.toml`, `services/api/Dockerfile`, `services/api/tests/test_api.py`, `services/api/tests/test_backends.py`, `docs/API.md`
- Modify: `docker-compose.yml` (add `api` on port 8080 for local dev)

**Interfaces:**
- Consumes: `match_rules`, `build_prompt`, `parse_output`, `Match`; `models/production.yaml`; `trade_matches.jsonl`.
- Produces endpoints:

  | Method + path | Request | Response |
  |---|---|---|
  | `GET /health` | – | `{"status": "ok"\|"loading", "backend": str, "model_version": str, "predictions_loaded": int}` |
  | `POST /match` | `{"asset_text": str}` (1–300 chars) | `Match` as JSON |
  | `GET /trades/{ticker}` | path ticker, any case; `?limit=50` | `{"ticker": str, "count": int, "trades": [...trade_matches rows...]}`, newest first |

- Backend chosen by env `MATCHER_BACKEND` = `rules` \| `gemini` \| `finetuned` (default `finetuned`, falls back to `rules` if the model fails to load, and says so in `/health`).

- [ ] **Step 1: Failing tests** (`TestClient`, backends faked):
  - `/health` → 200 with all keys
  - `/match` with `SP Apple Inc. - Common Stock (AAPL) [ST]` → 200, `ticker == "AAPL"`
  - `/match` with `""` → 422; with 301 chars → 422; with missing field → 422
  - `/match` while the model is still loading → 503 `{"detail": "model loading, retry shortly"}` (Review Focus #5)
  - `/trades/aapl` and `/trades/AAPL` return the same body; unknown ticker `ZZZZ` → 200 with `count: 0`
  - `/trades/AAPL?limit=2` → 2 rows, sorted by `trade_date` descending; `unsure` rows are included and flagged
  - backend test: `finetuned` backend loading a missing GGUF falls back to `rules` and `/health` reports `backend: "rules"`
- [ ] **Step 2:** Run `uv run pytest services/api/tests -v`. FAIL.
- [ ] **Step 3:** Implement. Model and predictions load in a background thread at startup (download from GCS to `/tmp`), so the container starts listening immediately.
- [ ] **Step 4:** Run. PASS. Check `/docs` renders the OpenAPI page.
- [ ] **Step 5:** Write `docs/API.md`: each endpoint, schemas, and `curl` examples for local (`localhost:8080`) and Cloud Run URLs.
- [ ] **Step 6:** Commit: `feat: FastAPI service with /match and /trades`.

---

## Phase 5: Deploy and monitor

### Task 10: Cloud Run deployment

**Files:**
- Create: `services/api/cloudbuild.yaml`, `scripts/deploy_api.sh`, `scripts/smoke_test.sh`
- Modify: `docs/DEPLOY.md`

**Interfaces:**
- Produces: Cloud Run service `capitolgains-api` in `us-central1`, running as `api-sa`, 2 vCPU / 4 GiB (GGUF ~0.8 GB in memory plus headroom), min instances 0, max 3, public URL.

- [ ] **Step 1:** `cloudbuild.yaml`: build `services/api`, push to Artifact Registry tagged with git SHA, `gcloud run deploy` with env `MATCHER_BACKEND`, `MODEL_POINTER` (from `models/production.yaml`), `PREDICTIONS_POINTER`.
- [ ] **Step 2:** `scripts/deploy_api.sh` = one command wrapping `gcloud builds submit --config services/api/cloudbuild.yaml`.
- [ ] **Step 3:** `scripts/smoke_test.sh <URL>`: polls `/health` until `ok` (max 120 s), then `/match` (expects `AAPL`) and `/trades/AAPL` (expects `count > 0`); exits non-zero on any failure.
- [ ] **Step 4:** Deploy, run smoke test. Expected: all three checks pass. Access: `--allow-unauthenticated` if the team agrees, otherwise grant `roles/run.invoker` to the teaching staff's accounts and document the `gcloud auth print-identity-token` curl.
- [ ] **Step 5:** `docs/DEPLOY.md`: config table (image, region, memory, env vars, service account), redeploy = `scripts/deploy_api.sh`, rollback = `gcloud run services update-traffic --to-revisions=<prev>=100`.
- [ ] **Step 6:** Commit: `feat: Cloud Run deployment and smoke test`.

### Task 11: Logging, metrics, and monitoring docs

**Files:**
- Create: `services/api/logging_setup.py`, `services/api/tests/test_logging.py`, `infra/monitoring/dashboard.json`, `infra/monitoring/alerts.yaml`, `docs/MONITORING.md`

**Interfaces:**
- Produces: one JSON log line per request with fields `severity, endpoint, status, latency_ms, backend, model_version, ticker, unsure`; log-based metrics `matcher_unsure_count` and `matcher_request_count` (unsure rate = ratio, MS1's drift signal).

- [ ] **Step 1: Failing test:** a `/match` call emits exactly one log record parseable as JSON with the fields above; an unhandled exception in a route emits a record with `severity: "ERROR"` and the stack trace (so Error Reporting picks it up).
- [ ] **Step 2:** Run. FAIL. **Step 3:** Implement as FastAPI middleware writing JSON to stdout (Cloud Run ships stdout to Cloud Logging). **Step 4:** Run. PASS.
- [ ] **Step 5:** Create the two log-based metrics, import `dashboard.json` (requests, p50/p95 latency, 5xx rate, unsure rate, instance count), create the alert (5xx rate > 5% over 5 min → email the team).
- [ ] **Step 6:** `docs/MONITORING.md`: what is monitored and why, console links, `gcloud logging read 'resource.labels.service_name="capitolgains-api" severity>=ERROR' --limit 20` examples, how to read the unsure-rate chart. Training/pipeline monitoring lives in W&B and the Vertex Pipelines console (link both).
- [ ] **Step 7:** Commit: `feat: structured logging, monitoring dashboard, and alerting`.

### Task 12: Wrap-up

**Files:** Modify `README.md` (architecture diagram gains the cloud half), `TODO.md` (check off items, add follow-ups), `services/web/public/app.js` (Congress table reads `GET /trades/{ticker}` when `API_URL` is set; placeholder otherwise).

- [ ] **Step 1:** Run every test suite: `uv run pytest services -q`. Expected: all pass. Record coverage (`--cov`) for the MS4 target.
- [ ] **Step 2:** Update README diagram and links to `docs/API.md`, `docs/DEPLOY.md`, `docs/MONITORING.md`, `docs/TRAINING.md`.
- [ ] **Step 3:** Commit: `docs: MS3 architecture, API, deploy, monitoring, and training guides`; open a PR into `main`.

---

## Workstreams and sequencing (5 people, MS3 due Nov 12)

| Week | Data (2 people) | Model (1–2 people) | API + cloud (1–2 people) |
|---|---|---|---|
| 1 (Oct 21–27) | Tasks 1–2 (pull, extract, OCR) | Task 3 (rules), Task 4 (Gemini labeler) | Task 0 (GCP, DVC), Task 9 with `rules`/`gemini` backends |
| 2 (Oct 28–Nov 3) | Task 5 answer key (**everyone hand-checks ~60 rows**) | Tasks 6–7 (first Vertex run, W&B) | Tasks 10–11 (deploy, logging) |
| 3 (Nov 4–11) | Task 8 pipeline | Quantize, promote, swap `finetuned` backend in | Task 12, smoke tests, report screenshots |

Critical path: **Task 2 → Task 4 → Task 5 → Task 7.** The API ships early with the rules/Gemini backends, so there's always a working deployment (MS1: "a simple Gemini version ships first").

## Decisions recorded here

- One FastAPI service, batch predictions from the pipeline; no separate model service, no Cloud SQL (team decision).
- Weights in GCS + W&B artifacts, not git, not Hugging Face Hub (keeps everything inside the course GCP project; HF is only used to download the base model).
- Tesseract for OCR (free); switch to Document AI only if OCR rows drag hard-case F1 down.
- Gemma 3 1B first; 4B only if the 3-point F1 target is missed.
