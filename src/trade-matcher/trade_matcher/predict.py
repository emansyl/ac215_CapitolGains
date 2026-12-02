"""The matcher the API and the batch-prediction step use: rules first, the fine-tuned model for the hard rows.

Order, cheapest and most certain first:
1. explicit "(TICKER)" in the text -> that ticker (method "explicit")
2. asset type that never has a ticker -> None (method "rules")
3. the fine-tuned model, if loaded -> its answer; unsure when confidence < threshold or the ticker isn't listed
4. no model (still loading, or failed to load) -> fuzzy name match (method "rules", always unsure)
"""

import json
import logging
import tempfile
from pathlib import Path
from typing import Any

from trade_matcher import storage
from trade_matcher.rules import RuleMatcher, explicit_ticker, mask_ticker
from trade_matcher.schema import TICKERED_CODES, Match

log = logging.getLogger(__name__)


class TradeMatcher:
    def __init__(self, rules: RuleMatcher | None = None):
        self.rules = rules or RuleMatcher()
        self.known = set(self.rules.companies.values())
        self.model: Any = None
        self.tok: Any = None
        self.device = "cpu"
        self.threshold = 0.6
        self.model_version: str | None = None
        self.model_info: dict = {}
        self.use_candidates = True

    @property
    def backend(self) -> str:
        return "finetuned" if self.model is not None else "rules"

    def load_model(self, model_uri: str, device: str = "cpu", quantize: str | None = None):
        """model_uri: folder (local or gs://) holding adapter/ and serving.json, as written by train.py.
        quantize: "int8" to serve the compressed model (default from MODEL_QUANTIZE; "none" turns it off)."""
        import os

        from trade_matcher.model import load_finetuned

        if quantize is None:
            quantize = os.environ.get("MODEL_QUANTIZE", "int8")
        quantize = None if quantize in ("", "none") else quantize

        local = storage.download_dir(model_uri, Path(tempfile.mkdtemp(prefix="model-")))
        info = json.loads((local / "serving.json").read_text())
        metrics_file = local / "metrics.json"
        self.model_info = {**info, "metrics": json.loads(metrics_file.read_text()) if metrics_file.exists() else {}}
        self.model, self.tok = load_finetuned(
            str(local / "adapter"), info["base_model"], device, info.get("base_revision"), quantize
        )
        self.model_info["quantization"] = quantize or "none"
        self.device = device
        self.threshold = info.get("confidence_threshold", 0.6)
        self.use_candidates = info.get("candidates", True)
        self.model_version = model_uri.rstrip("/").split("/")[-1]
        log.info(f"loaded model {model_uri} ({info['base_model']})")

    def match_many(self, items: list[dict]) -> list[Match]:
        """items: [{"asset_text": ..., "asset_type_code": ...}] -> one Match each, model calls batched."""
        results: list[Match | None] = [None] * len(items)
        hard: list[tuple[int, dict]] = []
        for i, item in enumerate(items):
            text, code = (item.get("asset_text") or "").strip(), item.get("asset_type_code")
            if not text:
                results[i] = Match(ticker=None, asset_type=code, unsure=True, method="rules")
            elif ticker := explicit_ticker(text):
                results[i] = Match(ticker=ticker, asset_type=code, method="explicit")
            elif code and code not in TICKERED_CODES:
                results[i] = Match(ticker=None, asset_type=code, method="rules")
            elif self.model is None:
                results[i] = self.rules.match(text, code)
            else:
                ex = {"input": mask_ticker(text), "asset_type_code": code}
                if self.use_candidates:
                    ex["candidates"] = self.rules.candidates(text)
                hard.append((i, ex))
        if hard:
            from trade_matcher.model import generate
            from trade_matcher.prompt import is_valid_answer, parse_output

            for (i, ex), (raw, conf) in zip(hard, generate(self.model, self.tok, [e for _, e in hard], self.device)):
                ticker = parse_output(raw)
                unsure = (
                    conf < self.threshold
                    or not is_valid_answer(raw)
                    or (ticker is not None and ticker not in self.known)
                )
                results[i] = Match(
                    ticker=ticker,
                    asset_type=ex["asset_type_code"],
                    unsure=unsure,
                    method="model",
                    model_version=self.model_version,
                    extra={"confidence": round(conf, 3)},
                )
        return results  # type: ignore[return-value]

    def match(self, asset_text: str, asset_type_code: str | None = None) -> Match:
        return self.match_many([{"asset_text": asset_text, "asset_type_code": asset_type_code}])[0]


def days_between(start: str | None, end: str | None) -> int | None:
    from datetime import date

    if not start or not end:
        return None
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def batch_predict(matcher: TradeMatcher, trades: list[dict]) -> list[dict]:
    """Every trade row + its match: the file the API serves at GET /trades/{ticker}."""
    matches = matcher.match_many(trades)
    out = []
    for t, m in zip(trades, matches):
        out.append(
            {
                **t,
                "ticker": m.ticker,
                "unsure": m.unsure,
                "method": m.method,
                "model_version": m.model_version,
                "confidence": m.extra.get("confidence"),
                "days_to_disclose": days_between(t.get("trade_date"), t.get("notification_date")),
            }
        )
    return out
