"""Embedding service: turns text into 384-number vectors. Used by both data-processor (documents) and frontend-app (search queries)."""

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastembed import TextEmbedding
from pydantic import BaseModel

MODEL_NAME = "BAAI/bge-small-en-v1.5"  # small (~130 MB), CPU-friendly, 384 dimensions
MODEL_DIR = "/models"  # model is downloaded here when the image is built

log = logging.getLogger("model-deploy")


class EmbedRequest(BaseModel):
    texts: list[str]
    is_query: bool = False  # bge embeds search questions slightly differently from documents


def create_app(embedder=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI):
        if embedder is not None:
            application.state.embedder = embedder
            yield
            return

        log_dir = Path(os.environ.get("LOG_DIR", "logs"))
        log_dir.mkdir(parents=True, exist_ok=True)
        formatter = logging.Formatter("%(asctime)s model-deploy %(message)s")
        handlers = (logging.StreamHandler(), logging.FileHandler(log_dir / "model-deploy.log"))
        previous_log_level = log.level
        log.setLevel(logging.INFO)
        for handler in handlers:
            handler.setFormatter(formatter)
            log.addHandler(handler)

        try:
            application.state.embedder = TextEmbedding(MODEL_NAME, cache_dir=os.environ.get("MODEL_DIR", MODEL_DIR))
            yield
        finally:
            for handler in handlers:
                log.removeHandler(handler)
                handler.close()
            log.setLevel(previous_log_level)

    application = FastAPI(lifespan=lifespan)

    @application.get("/health")
    def health():
        return {"model": MODEL_NAME}

    @application.post("/embed")
    def embed(req: EmbedRequest):
        model = application.state.embedder
        vectors = model.query_embed(req.texts) if req.is_query else model.embed(req.texts)
        vectors = [v.tolist() for v in vectors]
        log.info("embedded %s %s text(s)", len(vectors), "query" if req.is_query else "passage")
        return {"vectors": vectors}

    return application


app = create_app()
