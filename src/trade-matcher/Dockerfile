# trade-matcher: one image, one CLI (cli.py) for every ML step, so each runs identically on a laptop, as a Vertex AI
# custom training job, as a Vertex AI pipeline component, and as the Cloud Run API (the default command).
#   docker run IMAGE train --config configs/smoke.yaml     # any cli.py subcommand
#   docker run -p 8080:8080 IMAGE                          # the API
# Built for linux/amd64 (Cloud Build's default). uv resolves torch from the CPU-only index on Linux (pyproject.toml),
# which keeps the image ~1.5 GB instead of ~6 GB with CUDA. Training a 0.5B LoRA on 8 vCPUs takes ~30 min.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11.29 /uv /usr/local/bin/uv
# Tesseract (with its orientation data) for OCR of scanned paper PTRs in the extract step (~30 MB).
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr && rm -rf /var/lib/apt/lists/*
# Non-root from the start (a `chown -R` at the end would copy every file into a new layer and double the image).
RUN useradd --create-home --uid 1000 app && mkdir /app && chown app /app
USER app
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy HF_HOME=/app/.cache/huggingface PYTHONUNBUFFERED=1

COPY --chown=app pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --extra ml --extra api --extra ocr
ENV PATH="/app/.venv/bin:$PATH" APP_ROOT=/app

# Bake the pinned base model into the image: no Hugging Face download at API cold start or in each training job.
ARG BASE_MODEL=Qwen/Qwen2.5-0.5B-Instruct
ARG BASE_REVISION=7ae557604adf67be50417f59c2c2f167def9a775
RUN python -c "from huggingface_hub import snapshot_download; snapshot_download('${BASE_MODEL}', revision='${BASE_REVISION}', allow_patterns=['*.json','*.safetensors','*.txt'])"
ENV HF_HUB_OFFLINE=1

COPY --chown=app trade_matcher ./trade_matcher
COPY --chown=app configs ./configs
COPY --chown=app cli.py ./
ENV PORT=8080
ENTRYPOINT ["python", "cli.py"]
CMD ["serve"]
