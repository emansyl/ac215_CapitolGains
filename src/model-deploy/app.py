"""Embedding service: turns text into 384-number vectors. Used by both data-processor (documents) and frontend-app (search queries)."""

import logging
from pathlib import Path

from fastapi import FastAPI
from fastembed import TextEmbedding
from pydantic import BaseModel

MODEL_NAME = "BAAI/bge-small-en-v1.5"  # small (~130 MB), CPU-friendly, 384 dimensions
MODEL_DIR = "/models"  # model is downloaded here when the image is built

Path("/app/logs").mkdir(exist_ok=True)
logging.basicConfig(level=logging.INFO, format="%(asctime)s model-deploy %(message)s",
                    handlers=[logging.StreamHandler(), logging.FileHandler("/app/logs/model-deploy.log")])
log = logging.getLogger("model-deploy")

model = TextEmbedding(MODEL_NAME, cache_dir=MODEL_DIR)
app = FastAPI()


class EmbedRequest(BaseModel):
    texts: list[str]
    is_query: bool = False  # bge embeds search questions slightly differently from documents


@app.get("/health")
def health():
    return {"model": MODEL_NAME}


@app.post("/embed")
def embed(req: EmbedRequest):
    vectors = model.query_embed(req.texts) if req.is_query else model.embed(req.texts)
    vectors = [v.tolist() for v in vectors]
    log.info(f"embedded {len(vectors)} {'query' if req.is_query else 'passage'} text(s)")
    return {"vectors": vectors}
