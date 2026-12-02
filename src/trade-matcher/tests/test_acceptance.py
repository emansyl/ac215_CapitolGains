"""Acceptance tests: user stories, driven through the HTTP API the web app uses.

The trades in tests/fixtures/acceptance_trades.jsonl (synthetic members, realistic PTR rows) go through the same
batch prediction the pipeline runs (rule backend over the golden SEC slice), are written as trade_matches.jsonl, and
the API loads that file exactly as it loads the pipeline's output in production.
"""

import json
import os

import pytest
from fastapi.testclient import TestClient

from tests.conftest import FIXTURES
from trade_matcher import api
from trade_matcher.member_index import member_id_for
from trade_matcher.predict import TradeMatcher, batch_predict

pytestmark = pytest.mark.acceptance

ALEX = member_id_for("Synthetic Alex Example", "ZZ01")
CASEY = member_id_for("Synthetic Casey Placeholder", "ZZ03")


@pytest.fixture
def predictions(tmp_path, golden_rules):
    trades = [json.loads(line) for line in (FIXTURES / "acceptance_trades.jsonl").read_text().splitlines() if line]
    out = tmp_path / "trade_matches.jsonl"
    out.write_text("".join(json.dumps(r) + "\n" for r in batch_predict(TradeMatcher(golden_rules), trades)))
    return out


@pytest.fixture
def client(monkeypatch, golden_rules, predictions):
    monkeypatch.setenv("SKIP_STARTUP_LOAD", "1")
    api.state.__init__()
    api.state.matcher = TradeMatcher(golden_rules)
    api.state.status = "ok"
    api.load_predictions(str(predictions))
    with TestClient(api.app) as c:
        yield c
    api.state.__init__()


def test_journalist_looks_up_one_ticker(client):
    """As a journalist, when I look up MSFT trades I get only MSFT rows, newest first, each with the member, date,
    amount range, filing link and a sure/unsure flag, so I can cite the filing for every trade I report."""
    body = client.get("/trades/msft").json()
    assert body["ticker"] == "MSFT" and body["count"] == body["total"] == 4
    trades = body["trades"]
    assert {t["ticker"] for t in trades} == {"MSFT"}
    for t in trades:
        assert t["member"] and t["member_id"].startswith("m_") and t["trade_date"]
        assert t["filing_url"].startswith("https://") and isinstance(t["unsure"], bool)
        assert "amount_range" in t  # null only on OCR rows, where the amount is a tick box we don't read
    assert [t["trade_date"] for t in trades] == sorted((t["trade_date"] for t in trades), reverse=True)
    assert {t["amount_range"] for t in trades if not t["ocr"]} == {"$1,001 - $15,000", "$15,001 - $50,000"}
    assert body["snapshot_version"].startswith("sha256:")


def test_reader_browses_members_and_pages_through_one_members_trades(client):
    """As a reader, I can list every member who filed, open one, and page through their trades; paging never skips
    or repeats a trade, and if the data is refreshed mid-browse I'm told instead of shown a mixed list."""
    first = client.get("/members?limit=2").json()
    assert first["total"] == 3 and first["returned"] == 2 and first["has_more"]
    version = first["snapshot_version"]
    second = client.get("/members", params={"limit": 2, "offset": 2, "version": version}).json()
    names = [m["name"] for m in first["members"] + second["members"]]
    assert names == ["Synthetic Alex Example", "Synthetic Bailey Sample", "Synthetic Casey Placeholder"]
    casey = next(m for m in second["members"] if m["id"] == CASEY)
    assert casey["trade_count"] == 6 and casey["latest_trade_date"] == "2026-05-06"

    pages, offset = [], 0
    while True:
        page = client.get(f"/members/{CASEY}/trades", params={"limit": 4, "offset": offset, "version": version}).json()
        assert page["member"]["name"] == "Synthetic Casey Placeholder"
        pages += page["trades"]
        if not page["has_more"]:
            break
        offset += 4
    assert len(pages) == 6 and len({t["row_id"] for t in pages}) == 6
    assert {t["ticker"] for t in pages} == {"AAPL", "TSLA", "BRK.B", "NFLX", None}  # the fund row is kept, unmatched

    stale = "sha256:" + "0" * 64
    conflict = client.get(f"/members/{CASEY}/trades", params={"offset": 4, "version": stale})
    assert conflict.status_code == 409 and conflict.json()["snapshot_version"] == version


def test_uncertain_matches_are_flagged_not_hidden(client):
    """As a reader, a trade whose ticker the system guessed from the company name still shows up, marked unsure,
    and I can choose to see only the certain ones."""
    trades = client.get("/trades/MSFT").json()["trades"]
    guessed = [t for t in trades if t["unsure"]]
    assert {t["asset_text"] for t in guessed} == {"Microsoft Corporation - Common Stock", "Mircosoft Corp"}
    assert all(t["method"] == "rules" for t in guessed)
    sure = client.get("/trades/MSFT?include_unsure=false").json()
    assert sure["count"] == 2 and not any(t["unsure"] for t in sure["trades"])

    live = client.post("/match", json={"asset_text": "Microsoft Corporation - Common Stock", "asset_type_code": "ST"})
    assert live.json()["ticker"] == "MSFT" and live.json()["unsure"] is True


def test_trade_endpoints_answer_while_the_model_loads(client):
    """As a reader arriving right after a deploy, while the model is still loading I can already browse trades and
    members; only live matching asks me to retry."""
    api.state.matcher = None
    api.state.status = "loading"
    assert client.get("/health").json()["status"] == "loading"
    assert client.get("/trades/MSFT").json()["count"] == 4
    assert client.get("/members").json()["total"] == 3
    assert client.get(f"/members/{ALEX}/trades").json()["total"] == 4
    assert client.get("/activity").status_code == 200
    busy = client.post("/match", json={"asset_text": "Apple Inc."})
    assert busy.status_code == 503 and "retry" in busy.json()["detail"]

    api.state.snapshot = None  # predictions not downloaded yet either: an empty answer, not an error
    empty = client.get("/trades/MSFT")
    assert empty.status_code == 200 and empty.json()["trades"] == []


@pytest.mark.parametrize(
    "method, url, body, message",
    [
        ("get", "/trades/$$$", None, "invalid ticker"),
        ("get", "/trades/MSFT?limit=0", None, "greater than or equal to 1"),
        ("get", "/trades/MSFT?limit=abc", None, "valid integer"),
        ("get", "/trades/MSFT?kind=gift", None, "invalid kind"),
        ("get", "/trades/MSFT?offset=10", None, "snapshot version required"),
        ("get", "/trades/MSFT?colour=red", None, "unknown or duplicate query parameter"),
        ("get", "/members?sort=age", None, "invalid sort"),
        ("get", "/members?query=" + "x" * 101, None, "query too long"),
        ("get", "/members/not-a-member/trades", None, "invalid member ID"),
        ("get", "/activity?ticker=MSFT&member_id=" + "m_" + "0" * 64, None, "not both"),
        ("post", "/match", {"asset_text": ""}, "at least 1 character"),
        ("post", "/match", {"asset_text": "x" * 301}, "at most 300 characters"),
        ("post", "/match", {"asset_text": "Apple", "asset_type_code": "stock"}, "pattern"),
        ("post", "/match", {}, "Field required"),
        ("post", "/match/batch", {"items": []}, "at least 1 item"),
        ("post", "/match/batch", {"items": [{"asset_text": "a"}] * 101}, "at most 100 items"),
    ],
)
def test_bad_input_gets_a_clear_422(client, method, url, body, message):
    """As an API user, a malformed request gets a 422 that says what was wrong, never a 500."""
    response = client.request(method, url, json=body)
    assert response.status_code == 422
    assert message in json.dumps(response.json()["detail"])


def test_malformed_json_body_is_a_422(client):
    response = client.post("/match", content=b"{not json", headers={"Content-Type": "application/json"})
    assert response.status_code == 422 and response.json()["detail"]


# ---------- API contract ----------

CONTRACT = FIXTURES / "openapi_contract.json"


def contract_of(schema: dict) -> dict:
    """paths -> methods -> {query/path parameters, response codes}: what the frontend and smoke test depend on."""
    out = {}
    for path, methods in sorted(schema["paths"].items()):
        for method, op in sorted(methods.items()):
            out.setdefault(path, {})[method] = {
                "parameters": sorted(f"{p['in']}:{p['name']}" for p in op.get("parameters", [])),
                "request_body": "requestBody" in op,
                "responses": sorted(op["responses"]),
            }
    return out


def test_openapi_contract_has_not_drifted():
    """Regenerate after an intended API change, and review the diff:
    TM_UPDATE_CONTRACT=1 uv run pytest tests/test_acceptance.py -k contract"""
    current = contract_of(api.app.openapi())
    if os.environ.get("TM_UPDATE_CONTRACT") == "1":
        CONTRACT.write_text(json.dumps(current, indent=2) + "\n")
    expected = json.loads(CONTRACT.read_text())
    assert current == expected, "API contract changed: regenerate with TM_UPDATE_CONTRACT=1 if intended"
