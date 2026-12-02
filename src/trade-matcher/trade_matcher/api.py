"""FastAPI service on Cloud Run: match a House trade row to a ticker, and list matched trades per ticker.

    GET  /health            liveness + which backend is serving (finetuned | rules) and the model version
    GET  /model             the served model's training metrics and W&B run
    POST /match             {"asset_text": "...", "asset_type_code": "ST"} -> Match
    POST /match/batch       {"items": [...up to 100...]} -> [Match]
    GET  /trades/{ticker}   matched trades from the latest batch prediction, newest first

The model and predictions load in separate background threads at startup, so the container listens immediately (Cloud
Run's startup probe passes) and /match answers with the rule baseline until the model is ready, instead of
timing out. Config is env vars only (no rebuild to switch models): MODEL_URI, PREDICTIONS_URI, MATCHER_BACKEND.
"""

import hashlib
import json
import logging
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from trade_matcher import storage
from trade_matcher.logging_setup import request_log, setup_logging
from trade_matcher.member_index import (
    DIRECTORY_SORTS,
    KIND_KEYS,
    PredictionSnapshot,
    activity_summary,
    build_snapshot,
    directory_page,
    member_trade_page,
    ticker_trade_page,
)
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
        self.snapshot: PredictionSnapshot | None = None


state = State()


def load(model_uri: str | None, predictions_uri: str | None, backend: str):
    """Prediction browsing and matcher readiness have independent failure and latency domains:
    predictions load on their own thread so a slow or hung download never delays /match."""

    def predictions():
        try:
            load_predictions(predictions_uri or "")
        except Exception:
            log.exception("prediction startup load failed")

    loader = threading.Thread(target=predictions, daemon=True) if predictions_uri else None
    if loader:
        loader.start()
    try:
        state.matcher = TradeMatcher()
        state.status = "loading"
        if backend == "finetuned" and model_uri:
            state.matcher.load_model(storage.resolve_model_uri(model_uri))
        state.status = "ok"
    except Exception as exc:
        log.exception("startup load failed")
        state.error = f"{type(exc).__name__}: {exc}"
        state.status = "degraded" if state.matcher else "error"
    if loader:
        loader.join()


def load_predictions(uri: str):
    if not uri.endswith(".jsonl"):
        uri = storage.read_text(uri).strip()
    # Hash actual bytes, including line endings; text-mode reads normalize CRLF.
    if storage.is_gcs(uri):
        from google.cloud import storage as gcs

        bucket, _, name = uri.removeprefix("gs://").partition("/")
        content = gcs.Client().bucket(bucket).blob(name).download_as_bytes()
    else:
        content = Path(uri).read_bytes()
    rows = [json.loads(line) for line in content.decode("utf-8").splitlines() if line.strip()]
    snapshot = build_snapshot(rows, uri, hashlib.sha256(content).hexdigest())
    state.snapshot = snapshot
    log.info("loaded prediction snapshot with %s rows", len(snapshot.rows))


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
    snapshot = state.snapshot
    return {
        "status": state.status,
        "backend": m.backend if m else None,
        "model_version": m.model_version if m else None,
        "predictions_tickers": len(snapshot.by_ticker) if snapshot else 0,
        "predictions_ready": snapshot is not None,
        "snapshot_version": snapshot.snapshot_version if snapshot else None,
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


def ready_snapshot() -> PredictionSnapshot:
    snapshot = state.snapshot
    if snapshot is None:
        raise HTTPException(503, "prediction snapshot unavailable")
    return snapshot


def _params(request, allowed):
    seen = set()
    for key, _ in request.query_params.multi_items():
        if key not in allowed or key in seen:
            raise HTTPException(422, "unknown or duplicate query parameter")
        seen.add(key)


def _ticker(value):
    value = value.strip().upper()
    if not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", value):
        raise HTTPException(422, "invalid ticker")
    return value


def _kind(kind):
    if kind is not None and kind not in KIND_KEYS:
        raise HTTPException(422, "invalid kind")


def _paging(offset, version):
    if (offset > 0 and version is None) or (version is not None and not re.fullmatch(r"sha256:[0-9a-f]{64}", version)):
        raise HTTPException(422, "valid snapshot version required")


def _conflict(snapshot, version):
    if version is not None and version != snapshot.snapshot_version:
        return JSONResponse(
            {"detail": "prediction snapshot changed", "snapshot_version": snapshot.snapshot_version}, status_code=409
        )


@app.get("/members")
def members(
    request: Request,
    query: str = "",
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    version: str | None = None,
    sort: str = "name",
):
    _params(request, {"query", "limit", "offset", "version", "sort"})
    if sort not in DIRECTORY_SORTS:
        raise HTTPException(422, "invalid sort")
    query = query.strip()
    if len(query) > 100:
        raise HTTPException(422, "query too long")
    _paging(offset, version)
    snapshot = ready_snapshot()
    return _conflict(snapshot, version) or directory_page(snapshot, query=query, limit=limit, offset=offset, sort=sort)


@app.get("/members/{member_id}/trades")
def member_trades(
    member_id: str,
    request: Request,
    ticker: str | None = None,
    kind: str | None = None,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    version: str | None = None,
):
    _params(request, {"ticker", "kind", "limit", "offset", "version"})
    if not re.fullmatch(r"m_[0-9a-f]{64}", member_id):
        raise HTTPException(422, "invalid member ID")
    if ticker is not None:
        ticker = _ticker(ticker)
    _kind(kind)
    _paging(offset, version)
    snapshot = ready_snapshot()
    conflict = _conflict(snapshot, version)
    if conflict:
        return conflict
    if member_id not in snapshot.members:
        raise HTTPException(404, "member unavailable in this snapshot")
    return member_trade_page(snapshot, member_id, ticker=ticker, kind=kind, limit=limit, offset=offset)


@app.get("/activity")
def activity(request: Request, member_id: str | None = None, ticker: str | None = None, version: str | None = None):
    """Buy/sell/unclear activity for everyone, one member, or one ticker: monthly counts, top tickers, latest trades."""
    _params(request, {"member_id", "ticker", "version"})
    if member_id is not None and ticker is not None:
        raise HTTPException(422, "use member_id or ticker, not both")
    if member_id is not None and not re.fullmatch(r"m_[0-9a-f]{64}", member_id):
        raise HTTPException(422, "invalid member ID")
    if ticker is not None:
        ticker = _ticker(ticker)
    _paging(0, version)
    snapshot = ready_snapshot()
    conflict = _conflict(snapshot, version)
    if conflict:
        return conflict
    scope: dict
    if member_id is not None:
        if member_id not in snapshot.members:
            raise HTTPException(404, "member unavailable in this snapshot")
        rows, scope = snapshot.by_member[member_id], {"member": dict(snapshot.members[member_id])}
    elif ticker is not None:
        rows, scope = snapshot.by_ticker.get(ticker, ()), {"ticker": ticker}
    else:
        today = date.today()
        key = (snapshot.snapshot_version, today)
        if _activity_cache.get("key") != key:
            _activity_cache.update(key=key, value=activity_summary(snapshot, snapshot.rows, today=today))
        return _activity_cache["value"]
    return {**scope, **activity_summary(snapshot, rows, today=date.today())}


_activity_cache: dict = {}


@app.get("/trades/{ticker}")
def trades(
    ticker: str,
    request: Request,
    limit: int = Query(50, ge=1, le=500),
    include_unsure: bool = True,
    kind: str | None = None,
    offset: int = Query(0, ge=0),
    version: str | None = None,
):
    _params(request, {"limit", "include_unsure", "kind", "offset", "version"})
    ticker = _ticker(ticker)
    _kind(kind)
    _paging(offset, version)
    snapshot = state.snapshot
    if snapshot is None:
        return {
            "ticker": ticker,
            "count": 0,
            "total": 0,
            "returned": 0,
            "has_more": False,
            "limit": limit,
            "offset": offset,
            "predictions_version": None,
            "snapshot_version": None,
            "trades": [],
        }
    conflict = _conflict(snapshot, version)
    if conflict:
        return conflict
    result = ticker_trade_page(snapshot, ticker, include_unsure=include_unsure, kind=kind, limit=limit, offset=offset)
    request.state.log = {"ticker": ticker, "count": result["count"]}
    return result
