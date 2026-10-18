# TODO

## RAG quality (from docs/RAG_EXAMPLE.md)

- [ ] Filter retrieval by ticker on the report page (`WHERE ticker = $1`, plus PTRs mentioning it). Fixes the wrong-company answer in Example 2.
- [ ] Drop 10-K cover pages / tables of contents before embedding (they match every question about the company).
- [ ] Compare Gemma 3 1B vs 4B vs Gemini on the same questions; check that each citation's ticker matches the sentence.

## LLM

- [x] MS2: local Gemma 3 1B answer step over retrieved chunks (`/api/ask`).
- [ ] Generate a cited summary from retrieved 10-K chunks (Items 1, 1A, 7).
- [ ] Require every generated sentence to cite a chunk; drop unsourced sentences.
- [ ] Label ~3,000 PTR trades with Gemini (asset text -> ticker); hand-check 300 as the answer key.
- [ ] Fine-tune a small open model (e.g. Gemma 3) with LoRA on Vertex AI; track runs in Weights & Biases.
- [ ] Quantize the fine-tuned model to serve cheaply on Cloud Run.
- [ ] Evaluate citations with RAGAS plus 100 hand checks (target: 90% supported).
- [x] Ask box answers with an LLM (Gemma 3 1B) citing the passages.

## Front end: wire real data into the report page

The page in `services/web/public/` follows the MS1 sketch but shows placeholder data (`PLACEHOLDER` in `app.js`). Only the Ask box is live (vector search).

- [ ] Add a `GET /api/report/:ticker` endpoint and replace `PLACEHOLDER` with its response; make the ticker search load it.
- [ ] KPI cards + 5-yr trend: compute revenue, operating margin, free cash flow, and debt/equity from XBRL in plain Python (with backup tags), and store them in a numbers table.
- [ ] Summary + Sources: cited summary from 10-K Items 1, 1A, 7 (LLM step above); each source links to the exact passage.
- [ ] Congressional trades table: parsed PTR trades matched to tickers (date, member, buy/sell, amount range, days to disclose = notification date − trade date, link to PDF).
- [ ] Price + trades chart: needs a daily stock price source (not one of our 3 data sources yet).
- [ ] Financials, Risks, Congress tabs: currently placeholder panels.

## Pipeline follow-ups

- [ ] OCR for scanned (paper) PTRs, which are skipped today.
- [ ] Split 10-Ks by section (Items 1, 1A, 7) instead of fixed word counts.
- [x] MS2: manifest.json + snapshot ID per pull, stored on every chunk (`data_version`).
- [ ] Version data/raw with DVC (GCS remote) once billing exists.
- [ ] Deploy to Cloud Run with `src/deployment/` once billing exists (scripts ready, not run).
- [ ] Once data is versioned with DVC and the RAG database runs in a production cloud setup, remove the "already exists locally" skips (and `REFRESH`) from `pull_data.py` and `preprocess.py`. Data and embeddings will come from versioned cloud storage, so each run pulls a known version instead of checking local folders.
- [ ] Faster embedding on Apple Silicon. Docker on Mac can't use the GPU (containers run in a Linux VM), so CPU embedding runs ~7 chunks/s (all 25 10-Ks ≈ 50 min). Plan discussed:
  - Switch the embedder to `sentence-transformers` and pick the device by capability at startup: `cuda` if `torch.cuda.is_available()`, else `mps` if `torch.backends.mps.is_available()`, else `cpu`. (Checking CPU architecture doesn't work: Docker on Mac and AWS Graviton both report `aarch64` with no Apple GPU.)
  - Default: keep the CPU `embedder` container. Mac fast path: run the same `app.py` natively with `uv run uvicorn`, plus a `docker-compose.mac.yml` override that disables the container and sets `EMBEDDER_URL=http://host.docker.internal:8000`.
  - Prefer PyTorch MPS over MLX: one code path covers CUDA, Apple GPU, and CPU; MLX is Apple-only.
  - Watch-outs: use the CPU-only torch build on x86 (default pulls ~2 GB of CUDA); don't mix vectors from different backends in one table.
  - Alternative: Docker Model Runner (runs models on the host GPU, reachable from containers). Needs a newer Docker Desktop and a model from Docker's catalog; verify support first.
