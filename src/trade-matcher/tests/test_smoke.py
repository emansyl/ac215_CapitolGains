"""System smoke test: start the API through its real startup path (lifespan -> background loader -> env config), the
way Cloud Run starts the container, then make the same calls as smoke_test.sh. Hermetic: the SEC list comes from the
fixture slice via APP_ROOT, predictions from a local pointer file, and the backend is the rule baseline."""

import json
import shutil
import time

import pytest
from fastapi.testclient import TestClient

from tests.conftest import FIXTURES
from trade_matcher import api
from trade_matcher.predict import TradeMatcher, batch_predict
from trade_matcher.rules import sec_companies

pytestmark = [pytest.mark.smoke, pytest.mark.integration]


@pytest.fixture
def started(tmp_path, monkeypatch, golden_rules):
    sec = tmp_path / "app" / "data" / "raw" / "sec"
    sec.mkdir(parents=True)
    shutil.copy(FIXTURES / "sec_company_tickers_golden.json", sec / "company_tickers.json")
    trades = [json.loads(line) for line in (FIXTURES / "acceptance_trades.jsonl").read_text().splitlines() if line]
    preds = tmp_path / "predictions" / "run1.jsonl"
    preds.parent.mkdir()
    preds.write_text("".join(json.dumps(r) + "\n" for r in batch_predict(TradeMatcher(golden_rules), trades)))
    latest = tmp_path / "predictions" / "latest.txt"  # the pipeline's pointer: a file holding the jsonl path
    latest.write_text(str(preds) + "\n")

    monkeypatch.delenv("SKIP_STARTUP_LOAD", raising=False)
    monkeypatch.setenv("APP_ROOT", str(tmp_path / "app"))
    monkeypatch.setenv("PREDICTIONS_URI", str(latest))
    monkeypatch.setenv("MATCHER_BACKEND", "rules")
    monkeypatch.delenv("MODEL_URI", raising=False)
    sec_companies.cache_clear()
    api.state.__init__()
    with TestClient(api.app) as client:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            health = client.get("/health").json()
            if health["status"] in ("ok", "degraded") and health["predictions_ready"]:
                break
            time.sleep(0.05)
        yield client
    api.state.__init__()
    sec_companies.cache_clear()


def test_container_starts_and_answers_like_smoke_test_sh(started):
    health = started.get("/health").json()
    assert health["status"] == "ok" and health["backend"] == "rules" and health["predictions_ready"]
    assert health["predictions_tickers"] == 7 and health["error"] is None

    explicit = started.post(
        "/match", json={"asset_text": "SP Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"}
    )
    assert explicit.json()["ticker"] == "AAPL" and explicit.json()["method"] == "explicit"
    hard = started.post("/match", json={"asset_text": "Microsoft Corporation - Common Stock", "asset_type_code": "ST"})
    assert hard.json()["ticker"] == "MSFT"
    trades = started.get("/trades/AAPL?limit=2").json()
    assert trades["returned"] == 2 and trades["has_more"] is False
    assert started.get("/members").json()["total"] == 3
    assert started.get("/activity").status_code == 200
    model = started.get("/model").json()
    assert model["backend"] == "rules" and model["model_version"] is None


def test_bad_model_uri_degrades_to_the_rule_baseline(tmp_path, monkeypatch, golden_rules):
    """A broken MODEL_URI must not take the API down: /health says degraded and /match still answers."""
    monkeypatch.setattr("trade_matcher.api.TradeMatcher", lambda: TradeMatcher(golden_rules))
    api.state.__init__()
    api.load(str(tmp_path / "missing-model"), None, "finetuned")
    assert api.state.status == "degraded" and "missing-model" in api.state.error
    assert api.state.matcher.match("Apple Inc. (AAPL)").ticker == "AAPL"
    api.state.__init__()


def test_prediction_load_failure_is_logged_not_fatal(tmp_path, monkeypatch, golden_rules, caplog):
    monkeypatch.setattr("trade_matcher.api.TradeMatcher", lambda: TradeMatcher(golden_rules))
    api.state.__init__()
    api.load(None, str(tmp_path / "nope.jsonl"), "rules")
    assert api.state.status == "ok" and api.state.snapshot is None
    assert "prediction startup load failed" in caplog.text
    api.state.__init__()
