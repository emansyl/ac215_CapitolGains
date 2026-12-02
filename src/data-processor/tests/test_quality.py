"""Data quality: the shape and sanity of what the processor writes to Postgres, checked on the fixture run.
These are the checks we'd want to hold on every real load too (see report_data.report_problems)."""

import json
import math
import re
from collections import defaultdict
from datetime import date
from itertools import pairwise

import pytest

import preprocess
import report_data
from tests.conftest import SNAPSHOT

pytestmark = pytest.mark.quality

TICKER = re.compile(r"^[A-Z.]{1,6}$")


@pytest.fixture
def reports(processed):
    return {ticker: json.loads(row[2]) for ticker, row in processed.reports.items()}


def test_report_rows_have_required_fields(processed, reports):
    assert reports, "no report rows were loaded"
    for ticker, (row_ticker, company, _, facts, trades, version) in processed.reports.items():
        assert TICKER.match(ticker) and row_ticker == ticker
        assert company and facts and trades
        assert version == SNAPSHOT
    for report in reports.values():
        assert {"ticker", "company", "fiscal_year", "kpis", "series", "labels", "flags", "trades", "sources"} <= set(
            report
        )
        assert report["sources"]["xbrl"].startswith("https://")
        assert report_data.report_problems(report) == []


def test_fiscal_years_strictly_increase_and_values_are_finite(reports):
    for report in reports.values():
        for key, series in report["series"].items():
            assert 1 <= len(series) <= report_data.YEARS, key
            ends = [date.fromisoformat(p["end"]) for p in series]
            assert all(a < b for a, b in pairwise(ends)), key
            assert all(p["fy"] == f"FY{p['end'][:4]}" for p in series)
            assert all(isinstance(p["value"], int | float) and math.isfinite(p["value"]) for p in series), key


def test_margins_and_kpis_are_plausible(reports):
    for report in reports.values():
        assert all(-100 <= p["value"] <= 100 for p in report["series"]["net_margin"])
        assert all(p["value"] > 0 for p in report["series"]["revenue"])
        for kpi in report["kpis"]:
            assert kpi["series"] == [p["value"] for p in report["series"][kpi["key"]]]
            assert kpi["fy"] == report["series"][kpi["key"]][-1]["fy"]
            assert kpi["change"] is None or re.fullmatch(r"[+-]\d+(\.\d)?( pts|%)", kpi["change"])


def test_ptr_trades_are_valid(reports):
    trades = [t for report in reports.values() for t in report["trades"]]
    assert trades, "the fixture PTR has trades for our ticker"
    for t in trades:
        assert TICKER.match(t["ticker"])
        assert date.fromisoformat(t["trade_date"]) <= date.fromisoformat(t["filed"])
        assert t["days_to_disclose"] == (date.fromisoformat(t["filed"]) - date.fromisoformat(t["trade_date"])).days
        low, high = report_data.amount_bounds(t["amount"])
        assert high is None or low <= high
        assert t["type"] in report_data.TRADE_TYPES.values()
    assert [t["trade_date"] for t in trades] == sorted((t["trade_date"] for t in trades), reverse=True)


def test_every_chunk_is_versioned_non_empty_and_within_size(processed):
    assert processed.chunks
    for doc_type, ticker, source, source_url, section, index, content, version, processing, vector in processed.chunks:
        assert version == SNAPSHOT
        assert processing == preprocess.PROCESSING_VERSION
        assert content.strip() and "\x00" not in content
        assert 1 <= len(content.split()) <= preprocess.WORDS_PER_CHUNK
        assert doc_type in {"ptr", "10-K"}
        assert (ticker is None) == (doc_type == "ptr")
        assert (section is None) == (doc_type == "ptr")
        assert section is None or section in {f"Item {i}" for i in preprocess.ITEMS_TO_EMBED}
        assert source_url and source_url.endswith(source)
        embedding = json.loads(vector)
        assert len(embedding) == 384 and all(math.isfinite(x) for x in embedding)


def test_chunk_indexes_are_contiguous_per_document_section(processed):
    indexes = defaultdict(list)
    for row in processed.chunks:
        indexes[(row[2], row[4])].append(row[5])
    for key, found in indexes.items():
        assert found == list(range(len(found))), key


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        ({"ticker": "acme"}, "bad ticker"),
        ({"trade_date": "2026-02-01", "days_to_disclose": -12}, "after it was filed"),
        ({"days_to_disclose": 3}, "days_to_disclose"),
        ({"amount": "$15,000 - $1,001"}, "low > high"),
        ({"amount": "about $5"}, "unreadable amount"),
        ({"type": "Gift"}, "unknown trade type"),
        ({"filed": "01/20/2026"}, "malformed"),
    ],
)
def test_trade_validator_rejects_clearly_invalid_rows(change, problem):
    good = {
        "ticker": "BRK.B",
        "type": "Buy",
        "trade_date": "2026-01-05",
        "filed": "2026-01-20",
        "days_to_disclose": 15,
        "amount": "$1,001 - $15,000",
    }
    assert report_data.trade_problems(good) == []
    [found] = report_data.trade_problems(good | change)
    assert problem in found


def series(*points):
    return [{"fy": f"FY{end[:4]}", "end": end, "value": value} for end, value in points]


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        ({"ticker": ""}, "bad ticker"),
        ({"series": {"revenue": series(("2025-12-31", 1.0), ("2024-12-31", 2.0))}}, "not strictly increasing"),
        ({"series": {"revenue": series(("2024-12-31", 1.0), ("2024-12-31", 2.0))}}, "not strictly increasing"),
        ({"series": {"revenue": series(("2024-12-31", float("nan")))}}, "non-finite"),
        ({"series": {"eps_diluted": series(("2024-12-31", float("inf")))}}, "non-finite"),
        ({"trades": [{"ticker": "ACME"}]}, "trade on None"),
    ],
)
def test_report_validator_rejects_clearly_invalid_rows(change, problem):
    good = {
        "ticker": "ACME",
        "kpis": [],
        "series": {"revenue": series(("2024-12-31", 1.0), ("2025-12-31", 2.0))},
        "flags": [],
        "trades": [],
        "sources": {},
    }
    assert report_data.report_problems(good) == []
    problems = report_data.report_problems(good | change)
    assert problems and any(problem in p for p in problems)


def test_report_validator_lists_missing_fields():
    assert report_data.report_problems({"ticker": "ACME"}) == [
        "missing kpis",
        "missing series",
        "missing flags",
        "missing trades",
        "missing sources",
    ]
