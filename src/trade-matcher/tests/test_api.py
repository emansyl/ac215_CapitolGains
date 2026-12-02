import json
import logging

import pytest
from fastapi.testclient import TestClient

from trade_matcher import api
from trade_matcher.predict import TradeMatcher, batch_predict

pytestmark = pytest.mark.integration


@pytest.fixture
def client(monkeypatch, rules, tmp_path):
    monkeypatch.setenv("SKIP_STARTUP_LOAD", "1")
    api.state.__init__()
    api.state.matcher = TradeMatcher(rules)
    api.state.status = "ok"
    trades = [
        {
            "asset_text": "Apple Inc. - Common Stock (AAPL)",
            "asset_type_code": "ST",
            "trade_date": "2026-01-05",
            "notification_date": "2026-01-20",
        },
        {
            "asset_text": "Apple Inc. - Common Stock (AAPL)",
            "asset_type_code": "ST",
            "trade_date": "2026-03-01",
            "notification_date": "2026-03-02",
        },
        {
            "asset_text": "Apple Inc. - Common Stock",
            "asset_type_code": "ST",
            "trade_date": "2026-02-01",
            "notification_date": None,
        },
        {
            "asset_text": "US Treasury Bill",
            "asset_type_code": "GS",
            "trade_date": "2026-02-01",
            "notification_date": None,
        },
    ]
    preds = tmp_path / "trade_matches.jsonl"
    preds.write_text("".join(json.dumps(r) + "\n" for r in batch_predict(api.state.matcher, trades)))
    api.load_predictions(str(preds))
    with TestClient(api.app) as c:
        yield c


@pytest.mark.smoke
def test_health(client):
    body = client.get("/health").json()
    assert body["status"] == "ok" and body["backend"] == "rules" and body["predictions_tickers"] == 1


def test_match_explicit_and_name(client):
    assert (
        client.post(
            "/match", json={"asset_text": "SP Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"}
        ).json()["ticker"]
        == "AAPL"
    )
    body = client.post("/match", json={"asset_text": "Apple Inc. - Common Stock", "asset_type_code": "ST"}).json()
    assert body["ticker"] == "AAPL" and body["unsure"] is True and body["method"] == "rules"


@pytest.mark.parametrize(
    "payload",
    [{"asset_text": ""}, {"asset_text": "x" * 301}, {}, {"asset_text": "Apple", "asset_type_code": "stock"}],
)
def test_match_rejects_bad_input(client, payload):
    assert client.post("/match", json=payload).status_code == 422


def test_batch(client):
    items = [{"asset_text": "NVIDIA Corporation (NVDA)"}, {"asset_text": "US Treasury Bill", "asset_type_code": "GS"}]
    body = client.post("/match/batch", json={"items": items}).json()
    assert [b["ticker"] for b in body] == ["NVDA", None]
    assert client.post("/match/batch", json={"items": []}).status_code == 422


def test_503_while_starting(client):
    api.state.matcher = None
    assert client.post("/match", json={"asset_text": "Apple"}).status_code == 503


def test_trades_case_insensitive_sorted_and_limited(client):
    a, b = client.get("/trades/aapl").json(), client.get("/trades/AAPL").json()
    assert a == b and a["count"] == 3
    dates = [t["trade_date"] for t in a["trades"]]
    assert dates == sorted(dates, reverse=True)
    assert a["trades"][-1]["days_to_disclose"] == 15
    assert len(client.get("/trades/AAPL?limit=2").json()["trades"]) == 2
    assert client.get("/trades/AAPL?include_unsure=false").json()["count"] == 2
    assert client.get("/trades/ZZZZ").json()["count"] == 0
    assert client.get("/trades/AAPL?limit=0").status_code == 422


def test_one_structured_log_line_per_request(client, caplog):
    with caplog.at_level(logging.INFO, logger="trade-matcher-api.requests"):
        client.post("/match", json={"asset_text": "Apple Inc. (AAPL)"})
    (record,) = [r for r in caplog.records if r.name == "trade-matcher-api.requests"]
    fields = record.json_fields
    assert fields["endpoint"] == "/match" and fields["status"] == 200 and fields["ticker"] == "AAPL"
    assert {"latency_ms", "backend", "unsure", "match_method", "http_method"} <= set(fields)


def test_json_formatter_emits_severity_and_stack():
    from trade_matcher.logging_setup import JsonFormatter

    try:
        raise ValueError("boom")
    except ValueError:
        import sys

        record = logging.LogRecord("x", logging.ERROR, __file__, 1, "failed", None, sys.exc_info())
    entry = json.loads(JsonFormatter().format(record))
    assert entry["severity"] == "ERROR" and "ValueError: boom" in entry["stack_trace"]
