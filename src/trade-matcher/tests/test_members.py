import hashlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from trade_matcher import api
from trade_matcher.member_index import directory_page, kind_of, member_id_for

pytestmark = pytest.mark.integration

FIXTURE = Path(__file__).parents[2] / "frontend-app/tests/fixtures/predictions.jsonl"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("SKIP_STARTUP_LOAD", "1")
    api.state.__init__()
    with TestClient(api.app) as c:
        yield c


def test_unloaded_vs_loaded_empty(client, tmp_path):
    assert client.get("/members").status_code == 503
    body = client.get("/trades/NVDA").json()
    assert body["snapshot_version"] is None and body["count"] == 0
    p = tmp_path / "empty.jsonl"
    p.write_bytes(b"")
    api.load_predictions(str(p))
    assert client.get("/members").json()["total"] == 0
    assert client.get("/members").status_code == 200
    assert client.get("/health").json()["predictions_ready"]


def test_member_not_found_vs_filtered_empty(client):
    api.load_predictions(str(FIXTURE))
    assert client.get("/members/m_" + "0" * 64 + "/trades").status_code == 404
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    response = client.get(f"/members/{mid}/trades?ticker=AAPL")
    assert response.status_code == 200 and response.json()["total"] == 0
    assert client.get("/members/not-an-id/trades").status_code == 422


def test_page_two_requires_version(client):
    assert client.get("/members?offset=50").status_code == 422
    api.load_predictions(str(FIXTURE))
    version = api.state.snapshot.snapshot_version
    assert client.get("/members", params={"offset": 1, "version": version}).status_code == 200
    assert client.get("/trades/NVDA?offset=1").status_code == 422


def test_version_checked_before_member_lookup(client, tmp_path):
    api.load_predictions(str(FIXTURE))
    assert client.get("/members/m_" + "0" * 64 + "/trades?version=sha256:" + "0" * 64).status_code == 409


def test_replaced_uri_conflicts(client, tmp_path):
    p = tmp_path / "rows.jsonl"
    p.write_bytes(FIXTURE.read_bytes())
    api.load_predictions(str(p))
    version = api.state.snapshot.snapshot_version
    p.write_bytes(p.read_bytes() + b"\n")
    api.load_predictions(str(p))
    r = client.get("/members", params={"version": version})
    assert r.status_code == 409
    assert r.json()["snapshot_version"] == api.state.snapshot.snapshot_version


@pytest.mark.parametrize("bad", ["{", "{}\n[]", '{}\n{"x":NaN}', "{}\nnull"])
def test_malformed_reload_never_publishes_partial_indexes(client, tmp_path, bad):
    api.load_predictions(str(FIXTURE))
    old = api.state.snapshot
    p = tmp_path / "bad.jsonl"
    p.write_text(bad)
    with pytest.raises((ValueError, TypeError)):
        api.load_predictions(str(p))
    assert api.state.snapshot is old
    assert client.get("/members").status_code == 200


def test_failed_reload_preserves_old_snapshot(client):
    api.load_predictions(str(FIXTURE))
    old = api.state.snapshot
    with pytest.raises(FileNotFoundError):
        api.load_predictions("/does-not-exist.jsonl")
    assert api.state.snapshot is old


def test_browsing_independent_of_rule_and_model_failure(client, monkeypatch, rules):
    def fail(*a, **kw):
        raise RuntimeError("offline")

    monkeypatch.setattr("trade_matcher.predict.RuleMatcher", fail)
    api.load(None, str(FIXTURE), "finetuned")
    assert api.state.matcher is None
    assert client.get("/members").status_code == 200
    assert client.get("/trades/NVDA").json()["count"] == 3
    api.state.matcher = None
    monkeypatch.setattr(
        api, "TradeMatcher", lambda: __import__("trade_matcher.predict", fromlist=["TradeMatcher"]).TradeMatcher(rules)
    )
    monkeypatch.setattr("trade_matcher.predict.TradeMatcher.load_model", fail)
    api.load("unused-model", str(FIXTURE), "finetuned")
    assert client.get("/members").status_code == 200


def test_ticker_and_member_rows_share_ids(client):
    api.load_predictions(str(FIXTURE))
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    a = client.get(f"/members/{mid}/trades?ticker=nvda&kind=buy").json()
    b = client.get("/trades/NVDA").json()
    assert {r["row_id"] for r in a["trades"]} <= {r["row_id"] for r in b["trades"]}
    assert any(r["member_id"] is None for r in b["trades"])
    assert a["total"] == 2


def test_pointer_and_direct_file_load(client, tmp_path):
    p = tmp_path / "pointer.txt"
    p.write_text(str(FIXTURE))
    api.load_predictions(str(p))
    assert api.state.snapshot.predictions_version == str(FIXTURE)
    assert api.state.snapshot.snapshot_version == "sha256:" + hashlib.sha256(FIXTURE.read_bytes()).hexdigest()


def test_old_captured_snapshot_consistent_after_swap(client, tmp_path):
    api.load_predictions(str(FIXTURE))
    old = api.state.snapshot
    p = tmp_path / "empty.jsonl"
    p.write_text("")
    api.load_predictions(str(p))
    assert directory_page(old, query="", limit=50, offset=0)["total"] == 4


@pytest.mark.parametrize(
    "query",
    [
        "limit=0",
        "limit=101",
        "offset=-1",
        "offset=1.5",
        "query=" + "x" * 101,
        "limit=1&limit=2",
        "version=oops",
        "other=x",
        "query[]=x",
    ],
)
def test_directory_validation(client, query):
    api.load_predictions(str(FIXTURE))
    assert client.get("/members?" + query).status_code == 422


@pytest.mark.parametrize("query", ["ticker=AAPL!", "kind=other", "limit=501", "ticker=X&ticker=Y"])
def test_detail_validation(client, query):
    api.load_predictions(str(FIXTURE))
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    assert client.get(f"/members/{mid}/trades?{query}").status_code == 422


def test_slow_prediction_load_does_not_delay_matcher(client, monkeypatch, rules):
    import threading

    from trade_matcher.predict import TradeMatcher

    release, entered = threading.Event(), threading.Event()

    def slow(uri):
        entered.set()
        release.wait(5)

    monkeypatch.setattr(api, "load_predictions", slow)
    monkeypatch.setattr(api, "TradeMatcher", lambda: TradeMatcher(rules))
    t = threading.Thread(target=api.load, args=(None, "slow.jsonl", "rules"))
    t.start()
    try:
        assert entered.wait(2)
        for _ in range(200):
            if api.state.status == "ok":
                break
            threading.Event().wait(0.01)
        assert api.state.matcher is not None and api.state.status == "ok"
    finally:
        release.set()
        t.join(5)


def test_activity_endpoint_scopes_and_validation(client):
    assert client.get("/activity").status_code == 503
    api.load_predictions(str(FIXTURE))
    everyone = client.get("/activity").json()
    assert everyone["totals"]["trades"] == len(api.state.snapshot.rows)
    assert len(everyone["monthly"]) == 24 and everyone["snapshot_version"].startswith("sha256:")
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    one = client.get("/activity", params={"member_id": mid}).json()
    assert one["member"]["id"] == mid and one["totals"]["members"] == 1
    assert client.get("/activity?ticker=NVDA").json()["ticker"] == "NVDA"
    assert client.get("/activity", params={"member_id": "m_" + "0" * 64}).status_code == 404
    for bad in ["member_id=x", "ticker=AAPL!", f"member_id={mid}&ticker=NVDA", "other=1", "version=oops"]:
        assert client.get("/activity?" + bad).status_code == 422
    assert client.get("/activity?version=sha256:" + "0" * 64).status_code == 409


def test_directory_sort_param(client):
    api.load_predictions(str(FIXTURE))
    counts = [m["trade_count"] for m in client.get("/members?sort=trades").json()["members"]]
    assert counts == sorted(counts, reverse=True)
    assert client.get("/members?sort=bogus").status_code == 422


def test_kind_filter_includes_unclear_and_ticker_scope(client):
    api.load_predictions(str(FIXTURE))
    every = client.get("/trades/NVDA?limit=500").json()
    by_kind = {k: client.get(f"/trades/NVDA?kind={k}&limit=500").json() for k in ("buy", "sell", "exchange", "unclear")}
    assert sum(p["total"] for p in by_kind.values()) == every["total"]
    for k, p in by_kind.items():
        assert all(kind_of(r["txn_type"]) == k for r in p["trades"])
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    assert client.get(f"/members/{mid}/trades?kind=unclear").status_code == 200
    assert client.get("/trades/NVDA?kind=other").status_code == 422
