"""FastAPI service on Cloud Run: match a House trade row to a ticker, and list matched trades per ticker.

    GET  /health            liveness + which backend is serving (finetuned | rules) and the model version
    GET  /model             the served model's training metrics and W&B run
    POST /match             {"asset_text": "...", "asset_type_code": "ST"} -> Match
    POST /match/batch       {"items": [...up to 100...]} -> [Match]
    GET  /trades/{ticker}   matched trades from the latest batch prediction, newest first

The model and predictions load in a background thread at startup, so the container listens immediately (Cloud
Run's startup probe passes) and /match answers with the rule baseline until the model is ready, instead of
timing out. Config is env vars only (no rebuild to switch models): MODEL_URI, PREDICTIONS_URI, MATCHER_BACKEND.
"""

import json
import logging
import os
import threading
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from trade_matcher import storage
from trade_matcher.logging_setup import request_log, setup_logging
from trade_matcher.predict import TradeMatcher

log = logging.getLogger("trade-matcher-api")


class MatchRequest(BaseModel):
    asset_text: str = Field(..., min_length=1, max_length=300, examples=["Apple Inc. - Common Stock"])
    asset_type_code: str | None = Field(None, pattern=r"^[0-9A-Z]{2}$", examples=["ST"])


class BatchRequest(BaseModel):
    items: list[MatchRequest] = Field(..., min_length=1, max_length=100)


class State:
    def __init__(self):
        self.matcher: TradeMatcher | None = None
        self.status = "starting"  # starting -> loading -> ok | degraded
        self.error: str | None = None
        self.predictions: dict[str, list[dict]] = {}
        self.predictions_version: str | None = None


state = State()


def load(model_uri: str | None, predictions_uri: str | None, backend: str):
    """Runs in a thread. Rules come up first (seconds), then the model (a minute or so on CPU)."""
    try:
        state.matcher = TradeMatcher()
        state.status = "loading"
        if predictions_uri:
            load_predictions(predictions_uri)
        if backend == "finetuned" and model_uri:
            state.matcher.load_model(storage.resolve_model_uri(model_uri))
        state.status = "ok"
    except Exception as exc:  # serve the rule baseline rather than crash; /health says why
        log.exception("startup load failed")
        state.error = f"{type(exc).__name__}: {exc}"
        state.status = "degraded" if state.matcher else "error"


def load_predictions(uri: str):
    if not uri.endswith(".jsonl"):  # a pointer file holding the latest predictions URI
        uri = storage.read_text(uri).strip()
    by_ticker: dict[str, list[dict]] = {}
    for line in storage.read_text(uri).splitlines():
        if line.strip():
            row = json.loads(line)
            if row.get("ticker"):
                by_ticker.setdefault(row["ticker"], []).append(row)
    for rows in by_ticker.values():
        rows.sort(key=lambda r: r.get("trade_date") or "", reverse=True)
    state.predictions, state.predictions_version = by_ticker, uri
    log.info(f"loaded predictions for {len(by_ticker)} tickers from {uri}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    if os.environ.get("SKIP_STARTUP_LOAD") != "1":  # tests set up `state` themselves
        threading.Thread(
            target=load,
            args=(
                os.environ.get("MODEL_URI"),
                os.environ.get("PREDICTIONS_URI"),
                os.environ.get("MATCHER_BACKEND", "finetuned"),
            ),
            daemon=True,
        ).start()
    yield


app = FastAPI(title="CapitolGains trade matcher", version="0.3.0", lifespan=lifespan)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    """One structured JSON log line per request -> Cloud Logging (and the log-based metrics in MONITORING.md)."""
    start = time.perf_counter()
    request.state.log = {}
    try:
        response = await call_next(request)
    except Exception:
        log.exception("unhandled error", extra={"json_fields": {"endpoint": request.url.path}})
        response = JSONResponse({"detail": "internal error"}, status_code=500)
    request_log(
        request.url.path,
        request.method,
        response.status_code,
        (time.perf_counter() - start) * 1000,
        backend=state.matcher.backend if state.matcher else None,
        **request.state.log,
    )
    return response


def ready_matcher() -> TradeMatcher:
    if state.matcher is None:
        raise HTTPException(503, "starting up, retry in a few seconds")
    return state.matcher


@app.get("/health")
def health():
    m = state.matcher
    return {
        "status": state.status,
        "backend": m.backend if m else None,
        "model_version": m.model_version if m else None,
        "predictions_tickers": len(state.predictions),
        "error": state.error,
    }


@app.get("/model")
def model_info():
    m = ready_matcher()
    return {"backend": m.backend, "model_version": m.model_version, **m.model_info}


@app.post("/match")
def match(req: MatchRequest, request: Request):
    m = ready_matcher().match(req.asset_text, req.asset_type_code)
    request.state.log = {"ticker": m.ticker, "unsure": m.unsure, "match_method": m.method}
    return m.to_dict()


@app.post("/match/batch")
def match_batch(req: BatchRequest, request: Request):
    results = ready_matcher().match_many([i.model_dump() for i in req.items])
    request.state.log = {"n": len(results), "unsure_count": sum(r.unsure for r in results)}
    return [r.to_dict() for r in results]


@app.get("/trades/{ticker}")
def trades(ticker: str, request: Request, limit: int = Query(50, ge=1, le=500), include_unsure: bool = True):
    ticker = ticker.upper()
    rows = [r for r in state.predictions.get(ticker, []) if include_unsure or not r.get("unsure")]
    request.state.log = {"ticker": ticker, "count": len(rows)}
    return {
        "ticker": ticker,
        "count": len(rows),
        "predictions_version": state.predictions_version,
        "trades": rows[:limit],
    }
