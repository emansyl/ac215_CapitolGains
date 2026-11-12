# TODO

## RAG quality (from docs/RAG_EXAMPLE.md)

- [x] Filter retrieval by ticker (`WHERE ticker = $1`, plus PTRs listing it). Fixed the wrong-company answer in Example 2.
- [x] Drop 10-K cover pages / tables of contents before embedding: only Items 1, 1A and 7 are embedded.
- [x] Give the model exact numbers (`[F]`) instead of letting it do arithmetic.
- [x] "Who traded X" lists every trade on the page, but the 1B model names only one of them. Fixed: trade questions get stats computed in code from the trade-matcher (count, total, largest, most active), written as the first lines of the answer.
- [x] Questions naming several companies search all of them, each with its own share of results.
- [x] Deterministic answers: stored by a hash of the exact prompt + model (temperature 0 alone wasn't enough).
- [ ] Comparisons ("Apple vs Microsoft revenue growth"): compute the growth rates side by side in Python and have the model only describe them; the 1B model scrambles years.
- [ ] JPMorgan's MD&A lives in its annual report, not under Item 7; find it by its own heading.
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

The page in `src/frontend-app/public/` follows the MS1 sketch and loads `GET /api/report/:ticker`.

- [x] `GET /api/report/:ticker`; the ticker search loads it.
- [x] KPI cards + 5-yr trend: revenue, net margin, operating cash flow and diluted EPS from XBRL in plain Python (with backup tags), stored in the `reports` table.
- [x] Year-over-year flags (declines of 2%+, losses, margin drops), computed, not written by the model.
- [x] Congressional trades table: parsed PTR trades (date, member, buy/sell, amount range, days to disclose = filing date − trade date, link to PDF).
- [x] Financials and Congress tabs.
- [ ] Add operating margin, free cash flow and debt/equity (needs per-company tag fallbacks; banks report these differently).
- [ ] Summary + Sources: cited summary from 10-K Items 1, 1A, 7 (LLM step above); each source links to the exact passage.
- [ ] Risks tab: what changed in Item 1A since last year (needs the previous 10-K embedded too).
- [ ] Price + trades chart: needs a daily stock price source (not one of our 3 data sources yet).

## Pipeline follow-ups

- [ ] OCR for scanned (paper) PTRs, which are skipped today.
- [x] Split 10-Ks by section (Items 1, 1A, 7) before chunking.
- [x] MS2: manifest.json + snapshot ID per pull, stored on every chunk (`data_version`).
- [ ] Version data/raw with DVC, using the `capitolgains-512204-data` bucket as the remote.
- [x] Deploy to Cloud Run + Cloud SQL with `src/deployment/` (live 2026-10-20); CI on pull requests and auto-deploy on merge to `main` via GitHub Actions.
- [ ] Dockerfile hardening: non-root `USER`, base images pinned by digest, `exec` form for the model-deploy start command.
- [ ] Once data is versioned with DVC and the RAG database runs in a production cloud setup, remove the "already exists locally" skips (and `REFRESH`) from `pull_data.py` and `preprocess.py`. Data and embeddings will come from versioned cloud storage, so each run pulls a known version instead of checking local folders.
- [ ] Faster embedding on Apple Silicon. Docker on Mac can't use the GPU (containers run in a Linux VM), so CPU embedding runs ~7 chunks/s (all 25 10-Ks ≈ 50 min). Plan discussed:
  - Switch the embedder to `sentence-transformers` and pick the device by capability at startup: `cuda` if `torch.cuda.is_available()`, else `mps` if `torch.backends.mps.is_available()`, else `cpu`. (Checking CPU architecture doesn't work: Docker on Mac and AWS Graviton both report `aarch64` with no Apple GPU.)
  - Default: keep the CPU `embedder` container. Mac fast path: run the same `app.py` natively with `uv run uvicorn`, plus a `docker-compose.mac.yml` override that disables the container and sets `EMBEDDER_URL=http://host.docker.internal:8000`.
  - Prefer PyTorch MPS over MLX: one code path covers CUDA, Apple GPU, and CPU; MLX is Apple-only.
  - Watch-outs: use the CPU-only torch build on x86 (default pulls ~2 GB of CUDA); don't mix vectors from different backends in one table.
  - Alternative: Docker Model Runner (runs models on the host GPU, reachable from containers). Needs a newer Docker Desktop and a model from Docker's catalog; verify support first.
