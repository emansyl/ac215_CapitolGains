# One-shot job: runs pull_data.py, which downloads the raw data into /app/data/raw and writes manifest.json.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11.29 /uv /usr/local/bin/uv
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
ENV PATH="/app/.venv/bin:$PATH" APP_ROOT=/app

COPY pull_data.py pull_ptr_corpus.py make_data_doc.py ./
CMD ["python", "pull_data.py"]
