# Runs scripts/pull_data.py once. Built from the repo root (see docker-compose.yml) so it can copy scripts/.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11.29 /uv /usr/local/bin/uv
WORKDIR /app

COPY services/data-pull/pyproject.toml services/data-pull/uv.lock ./
RUN uv sync --frozen
ENV PATH="/app/.venv/bin:$PATH"

COPY scripts/pull_data.py scripts/
CMD ["python", "scripts/pull_data.py"]
