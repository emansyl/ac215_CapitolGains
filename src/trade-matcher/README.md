# trade-matcher (MS3)

This component reads a House trade-report row such as "Zions Bancorporation N.A. - Common Stock" and returns its ticker (`ZION`), `NONE`, or an answer flagged as unsure. One container and one CLI ([`cli.py`](cli.py)) run every step: on a laptop, as a Vertex AI training job, as a Vertex AI pipeline component, and as the Cloud Run API.

## Why this model

In MS2, the Congress tab only found trades that print the ticker in parentheses, and only for 5 stocks in 23 PTRs. Many rows name the company without the ticker, use an old name, or describe a bond or a fund. MS1 asked for a cheap model that maps those rows to tickers and flags the ones it isn't sure of. The team's original plan is in Connor's [`docs/plans/2026-10-15-trade-llm-api.md`](https://github.com/emansyl/ac215_CapitolGains/blob/feature/trade-llm-api/docs/plans/2026-10-15-trade-llm-api.md) on `feature/trade-llm-api`.

What we changed from that plan, and why:

- **Labels come free, so we skipped the Gemini labeling step.** 88% of stock rows print the ticker. We hide it ("Apple Inc. - Common Stock (AAPL)" becomes "Apple Inc. - Common Stock") and train the model to recover it. Asset types that never have a ticker (Treasuries, bonds, crypto) are labeled `NONE`. This needs no API key, costs nothing, and every label comes from the filing itself.
- **The splits hold out companies, not rows.** Apple appears hundreds of times. Splitting by row would put "Apple Inc." in both train and test and inflate the score, so every company is in exactly one split.
- **Retrieval plus a small LLM.** The rule matcher fuzzy-matches the name against the SEC's list of about 8,000 companies and gives its top 5 candidates. The model reads the asset text and the shortlist, then picks one, writes a ticker it knows, or says NONE. A plain fine-tune without the shortlist reached only about 0.28 val F1: a 0.5B model doesn't know the tickers of companies it never saw.
- **Base model: Qwen2.5-0.5B-Instruct**, pinned to a revision. It's Apache-2.0 and not license-gated, so no Hugging Face token is needed, and it is the same model family as the course's BabyKev demo. LoRA trains 2.2M of its 496M parameters. It's small enough to train on CPU on Vertex AI (~30 min) and to serve from Cloud Run on CPU.

## Results

Test split: 330 held-out examples from companies that appear in no other split. Dataset `457ec062c487`, built from 972 PTRs (2025-2026).

| | F1 | Precision | Wrong-ticker rate | **Shown as fact (coverage)** | **Accuracy of those** |
| --- | --- | --- | --- | --- | --- |
| Rule baseline (SEC fuzzy match, cutoff tuned on val) | **0.871** | **0.926** | **4.2%** | 36% | 97.5% |
| Fine-tuned Qwen2.5-0.5B + SEC shortlist (rag-v1) | 0.840 | 0.844 | 10.0% | **91%** | **97.7%** |

"Shown as fact" means answers not flagged unsure. The web app shows those without a "(?)". Every name match from the baseline is flagged, so only exact name matches and `NONE` rows count as sure.

At the same ~97.5% accuracy, the model states 2.5× as many matches as fact. Where it is worse is overall F1 and wrong tickers. Those come from the 14% of rows whose ticker isn't in the SEC list (OTC ADRs, renamed or delisted companies): the model guesses from memory, and those guesses are flagged unsure when they aren't SEC tickers. Scoring retrieval and selection separately confirms it: when the right ticker is on the shortlist, the model picks it 97.8% of the time (baseline 96.2%), and 89% of its errors are rows whose ticker was never on the list ([breakdown](../../docs/ms3/README.md#isolating-a-failure-retrieval-vs-selection)). Next steps are on the [MS3 slide](../../docs/ms3/README.md#next-steps). The confidence threshold (0.6) was picked on the val split.

Training: 204 steps (2 epochs, batch 16) take 3.5 min on an Apple M-series GPU and about 30 min on an 8 vCPU Vertex AI worker. Every run logs to W&B project `capitolgains-trade-matcher`.

## Steps (CLI)

```bash
cd src/trade-matcher && uv sync --all-extras
D=../../data/processed/trade-matcher
uv run python ../data-collector/pull_ptr_corpus.py                       # (run from src/data-collector) every PTR for 2025-26 -> data/raw/house/ptr-corpus
uv run python cli.py extract  --corpus ../../data/raw/house/ptr-corpus --out $D/trades.jsonl   # 20,509 rows from 972 PTRs (9,304 by OCR; needs tesseract, else scanned PTRs are skipped)
uv run python cli.py dataset  --trades $D/trades.jsonl --out-dir $D      # labels, company split, SEC shortlist, dataset version
uv run python cli.py baseline --data-dir $D                              # rule baseline -> W&B (job_type=baseline)
uv run python cli.py train    --config configs/qwen05b_lora.yaml         # LoRA fine-tune -> W&B, adapter in outputs/
uv run python cli.py promote  --candidate <run folder> --pointer <production.json>
uv run python cli.py predict  --model-uri <run folder or production.json> --trades $D/trades.jsonl --out $D/trade_matches.jsonl
uv run python cli.py serve                                               # API on :8080 (see docs/ms3/API.md)
```

Every path can be local or `gs://`. `configs/smoke.yaml` runs 5 steps on a tiny random model in about 20 seconds: use it before paying for a Vertex job.

## Files

| File | What |
| --- | --- |
| `trade_matcher/extract.py` | PTR PDF to trade rows (handles wrapped lines, owner codes, and description text that runs into the next row); scanned PTRs by Tesseract OCR after deskewing orientation and erasing the table grid |
| `trade_matcher/rules.py` | Rule baseline and the SEC shortlist (`candidates`) |
| `trade_matcher/dataset.py` | Free labels, dedup, company-level split, dataset version hash |
| `trade_matcher/prompt.py` | The one prompt format used for training, eval and serving |
| `trade_matcher/model.py` | Model loading, LoRA, masked-loss batches, batched greedy decoding with a confidence score, int8 weight-only compression for serving (`MODEL_QUANTIZE`), tiny test model |
| `trade_matcher/train.py` | Training loop with W&B tracking: config, versions, git SHA, dataset version, loss/LR/throughput, val/test metrics vs. baseline, predictions table, adapter artifact, per-epoch checkpoints and `resume_from` |
| `trade_matcher/evaluate.py` | Metrics shared by the baseline, training and the pipeline's promote step |
| `trade_matcher/predict.py` | Serving matcher: explicit ticker, then type rules, then model, then baseline fallback; batch prediction |
| `trade_matcher/api.py`, `logging_setup.py` | FastAPI service and structured JSON logs for Cloud Logging |
| `monitoring/` | Cloud Monitoring dashboard and 5xx alert definitions |
| `tests/` | 77 hermetic tests: no network, no downloads, no Tesseract (OCR tests use synthetic word boxes). Uses a fixture company list and a tiny random Qwen2 model with a character tokenizer. |
