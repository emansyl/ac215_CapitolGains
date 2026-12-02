import copy
import hashlib
import json
from pathlib import Path

import pytest

from trade_matcher.member_index import (
    build_snapshot,
    directory_page,
    member_id_for,
    member_trade_page,
    ticker_trade_page,
)

pytestmark = pytest.mark.unit


@pytest.fixture
def rows():
    return [
        json.loads(line)
        for line in (Path(__file__).parents[2] / "frontend-app/tests/fixtures/predictions.jsonl")
        .read_text()
        .splitlines()
    ]


def snap(rows):
    return build_snapshot(rows, "same.jsonl", hashlib.sha256(json.dumps(rows).encode()).hexdigest())


def page(s, mid):
    return member_trade_page(s, mid, ticker=None, kind=None, limit=500, offset=0)


def test_member_index_retains_unmatched_and_duplicate_rows(rows):
    s = snap(rows)
    assert len(s.rows) == len(rows)
    assert len({r["row_id"] for r in s.rows}) == len(rows)
    assert page(s, member_id_for("Synthetic Bailey Sample", None))["trades"][0]["ticker"] is None
    assert directory_page(s, query="", limit=50, offset=0)["total"] == 4


def test_ids_conservative_and_stable():
    assert member_id_for("  Jane Doe ", "MA-01") == member_id_for("jane doe", "ma-01")
    assert member_id_for("Jane Doe", None) != member_id_for("Jane Doe", "MA-01")
    assert member_id_for("Jane Doe", None) != member_id_for("Doe, Jane", None)
    for n in [None, 17, " "]:
        assert member_id_for(n, "MA-01") is None
    assert member_id_for("Ｊane Doe", None) == member_id_for("Jane Doe", None)


def test_input_and_output_cannot_mutate_snapshot(rows):
    rows[0]["extra"] = {"nested": [1]}
    s = snap(rows)
    rows[0]["extra"]["nested"].append(2)
    with pytest.raises(TypeError):
        s.rows[0]["extra"]["nested"][0] = 9
    out = ticker_trade_page(s, "NVDA", include_unsure=True, limit=500, offset=0)
    next(r for r in out["trades"] if "extra" in r)["extra"]["nested"].append(3)
    assert s.rows[0]["extra"]["nested"] == (1,)


def test_snapshot_content_changes_at_same_uri(rows):
    s = snap(rows)
    rows[0]["unsure"] = True
    assert s.snapshot_version != snap(rows).snapshot_version


def test_filters_precede_pagination(rows):
    s = snap(rows)
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    p = member_trade_page(s, mid, ticker=None, kind=None, limit=1, offset=0)
    assert (p["total"], p["returned"], p["has_more"]) == (3, 1, True)
    p = member_trade_page(s, mid, ticker="NVDA", kind="buy", limit=1, offset=99)
    assert p["total"] == 2 and p["trades"] == [] and not p["has_more"]


def test_partial_sales_and_unknown_types(rows):
    s = snap(rows)
    mid = member_id_for("Synthetic Alex Example", "ZZ-01")
    assert member_trade_page(s, mid, ticker=None, kind="sell", limit=50, offset=0)["total"] == 1
    assert page(s, member_id_for("Synthetic Bailey Sample", None))["total"] == 1


def test_directory_totals_cover_member_group(rows):
    p = directory_page(snap(rows), query=" alex ", limit=1, offset=0)
    assert p["total"] == 3
    assert p["members"][0]["trade_count"] == 1


def test_undated_and_equal_date_ties():
    s = snap([{"member": "X", "trade_date": d} for d in [None, "bad", "9999-99-99", "2026-02-01", "2026-02-01"]])
    p = page(s, member_id_for("X", None))
    assert [r["trade_date"] for r in p["trades"][:2]] == ["2026-02-01"] * 2
    assert [r["row_id"] for r in p["trades"][:2]] == sorted(r["row_id"] for r in p["trades"][:2])
    assert directory_page(s, query="", limit=50, offset=0)["members"][0]["latest_trade_date"] == "2026-02-01"


def test_ids_unchanged_by_prediction_outcome(rows):
    first = snap(rows)
    changed = copy.deepcopy(rows)
    changed[0].update(ticker="ZZZ", unsure=True, confidence=0.1, days_to_disclose=90, method="new", model_version="new")
    assert first.rows[0]["row_id"] == snap(changed).rows[0]["row_id"]


@pytest.mark.parametrize("row", [None, [], 1, {"x": float("nan")}])
def test_invalid_object_rejected(row):
    with pytest.raises((ValueError, TypeError)):
        snap([row])


def test_member_ticker_filter_matches_normalized_ticker_index(rows):
    raw = dict(rows[0], ticker=" brk.b ")
    s = snap([raw])
    mid = s.rows[0]["member_id"]
    assert ticker_trade_page(s, "BRK.B", include_unsure=True, limit=50, offset=0)["count"] == 1
    assert member_trade_page(s, mid, ticker="BRK.B", kind=None, limit=50, offset=0)["total"] == 1
    assert s.rows[0]["ticker"] == " brk.b "  # source value preserved


def test_activity_summary_buckets_kinds_and_drops_bad_dates():
    from datetime import date

    from trade_matcher.member_index import activity_summary

    base = {"member": "A Person", "state_district": "ZZ01", "asset_text": "x", "amount_range": None, "owner": None}
    rows = [
        {**base, "ticker": "NVDA", "txn_type": "P", "trade_date": "2026-10-02"},
        {**base, "ticker": "nvda", "txn_type": "S (partial)", "trade_date": "2026-09-30"},
        {**base, "ticker": "MSFT", "txn_type": None, "trade_date": "1268-03-01"},
        {**base, "ticker": None, "txn_type": "E", "trade_date": "2027-01-01"},
        {**base, "member": "B Person", "ticker": "MSFT", "txn_type": "S", "trade_date": None},
    ]
    s = snap(rows)
    a = activity_summary(s, s.rows, today=date(2026, 11, 30), months=3)
    assert a["totals"] == {"trades": 5, "members": 2, "buy": 1, "sell": 2, "exchange": 1, "unclear": 1}
    assert [m["month"] for m in a["monthly"]] == ["2026-09", "2026-10", "2026-11"]
    assert a["monthly"][0]["sell"] == 1 and a["monthly"][1]["buy"] == 1
    assert sum(m[k] for m in a["monthly"] for k in ("buy", "sell", "exchange", "unclear")) == 2
    assert [r["trade_date"] for r in a["recent"]] == ["2026-10-02", "2026-09-30", "1268-03-01"]
    assert a["recent"][0]["kind"] == "buy"
    assert a["top_tickers"] == [
        {"ticker": "MSFT", "asset": "x", "buy": 0, "sell": 1, "exchange": 0, "unclear": 1, "total": 2},
        {"ticker": "NVDA", "asset": "x", "buy": 1, "sell": 1, "exchange": 0, "unclear": 0, "total": 2},
    ]
    assert a["undated"] == 1


def test_directory_kind_counts_and_sorts(rows):
    s = snap(rows)
    page = directory_page(s, query="", limit=50, offset=0)
    for m in page["members"]:
        assert sum(m[f"{k}_count"] for k in ("buy", "sell", "exchange", "unclear")) == m["trade_count"]
    by_trades = directory_page(s, query="", limit=50, offset=0, sort="trades")["members"]
    assert [m["trade_count"] for m in by_trades] == sorted((m["trade_count"] for m in by_trades), reverse=True)
    by_recent = directory_page(s, query="", limit=50, offset=0, sort="recent")["members"]
    assert [m["latest_trade_date"] or "" for m in by_recent] == sorted(
        (m["latest_trade_date"] or "" for m in by_recent), reverse=True
    )
