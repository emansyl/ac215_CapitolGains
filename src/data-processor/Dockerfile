# One-shot job: chunk pulled documents, embed them via the model-deploy service, load into pgvector.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11.29 /uv /usr/local/bin/uv
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
ENV PATH="/app/.venv/bin:$PATH"

COPY preprocess.py report_data.py ./
CMD ["python", "preprocess.py"]
