"""Run with: uv run pytest (from src/data-processor). The report numbers are plain Python, so they're tested exactly."""

import pytest

import report_data
from tests.conftest import xbrl_facts

pytestmark = pytest.mark.unit


def fact(start, end, val, filed, form="10-K"):
    return {"start": start, "end": end, "val": val, "filed": filed, "form": form}


def xbrl(concepts):
    return {"entityName": "Acme", "facts": {"us-gaap": {c: {"units": u} for c, u in concepts.items()}}}


def test_annual_values_keeps_full_years_and_the_latest_filing():
    data = xbrl(
        {
            "Revenues": {
                "USD": [
                    fact("2023-01-01", "2023-12-31", 100, "2024-02-01"),
                    fact("2023-01-01", "2023-12-31", 105, "2025-02-01"),  # restated in the next 10-K: this one wins
                    fact("2024-10-01", "2024-12-31", 30, "2025-02-01"),  # a quarter tagged in the 10-K: skipped
                    fact("2024-01-01", "2024-12-31", 120, "2025-02-01"),
                    fact("2024-01-01", "2024-12-31", 999, "2025-03-01", form="10-Q"),
                ]
            }
        }
    )
    assert report_data.annual_values(data, "Revenues", "USD") == {"2023-12-31": 105, "2024-12-31": 120}


def test_per_share_values_come_from_the_newest_10k_only():
    # Before a 10-for-1 split, EPS was 3.85; the newest 10-K restates only the years it shows.
    data = xbrl(
        {
            "EarningsPerShareDiluted": {
                "USD/shares": [
                    fact("2021-01-01", "2021-12-31", 3.85, "2022-02-01"),
                    fact("2022-01-01", "2022-12-31", 0.40, "2023-02-01"),
                    fact("2023-01-01", "2023-12-31", 0.50, "2023-02-01"),
                ]
            }
        }
    )
    series = report_data.metric_series(data, ["EarningsPerShareDiluted"], "USD/shares")
    assert [p["value"] for p in series] == [0.40, 0.50]


def test_yoy_flags_catch_declines_and_losses():
    series = {
        "revenue": [
            {"fy": "FY2023", "end": "2023-12-31", "value": 100},
            {"fy": "FY2024", "end": "2024-12-31", "value": 90},
        ],
        "net_income": [
            {"fy": "FY2023", "end": "2023-12-31", "value": 10},
            {"fy": "FY2024", "end": "2024-12-31", "value": -2},
        ],
        "net_margin": [
            {"fy": "FY2023", "end": "2023-12-31", "value": 10.0},
            {"fy": "FY2024", "end": "2024-12-31", "value": -2.2},
        ],
    }
    labels = {"revenue": "Revenue", "net_income": "Net income", "net_margin": "Net margin"}
    assert report_data.yoy_flags(series, labels) == [
        "Revenue fell 10% in FY2024 ($100.00 to $90.00)",
        "Net income turned negative in FY2024 ($10.00 to -$2.00)",
        "Net margin fell 12.2 points in FY2024 (10.0% to -2.2%)",
    ]


def test_small_declines_are_not_flagged():
    series = {
        "revenue": [
            {"fy": "FY2023", "end": "2023-12-31", "value": 100},
            {"fy": "FY2024", "end": "2024-12-31", "value": 99},
        ]
    }
    assert report_data.yoy_flags(series, {"revenue": "Revenue"}) == []


def test_parse_trades_reads_ptr_rows_for_our_tickers():
    text = """Apple Inc. - Common Stock (AAPL)
[ST]
S (partial) 01/09/2026 01/09/2026 $100,001 -
$250,000
Strategy Inc - Class A Common Stock
(MSTR) [ST]
S 10/21/2025 10/21/2025 $15,001 -
$50,000
Microsoft Corporation - Common
Stock (MSFT) [ST]
P 07/24/2026 08/06/2026 $1,001 - $15,000"""
    assert report_data.parse_trades(text, {"AAPL", "MSFT"}) == [
        {"ticker": "AAPL", "type": "Sell (partial)", "trade_date": "01/09/2026", "amount": "$100,001 - $250,000"},
        {"ticker": "MSFT", "type": "Buy", "trade_date": "07/24/2026", "amount": "$1,001 - $15,000"},
    ]


def test_days_to_disclose_uses_the_filing_date():
    ptr = (
        "Microsoft Corporation (MSFT) [ST] P 09/01/2026 09/01/2026 $1,001 - $15,000",
        {"filing_date": "10/16/2026", "member": "Rep. A", "doc_id": "1", "source_url": "https://x"},
    )
    [trade] = report_data.build_trades([ptr], {"MSFT"})
    assert trade["trade_date"] == "2026-09-01" and trade["filed"] == "2026-10-16" and trade["days_to_disclose"] == 45


def test_facts_text_is_short_sentences_with_signed_numbers():
    series = [
        {"fy": "FY2023", "end": "2023-12-31", "value": 10e9},
        {"fy": "FY2024", "end": "2024-12-31", "value": -2.5e9},
    ]
    report = {
        "company": "Acme",
        "ticker": "ACME",
        "labels": {"net_income": "Net income"},
        "series": {"net_income": series},
        "flags": ["Net income turned negative in FY2024 ($10.0B to -$2.5B)"],
        "trades": [],
    }
    assert report_data.facts_text(report).splitlines() == [
        "Acme (ACME) numbers from SEC XBRL, by fiscal year:",
        "Net income: FY2023 $10.0B, FY2024 -$2.5B.",
        "Declines: Net income turned negative in FY2024 ($10.0B to -$2.5B).",
    ]
    assert report_data.trades_text(report) == "No House trades of ACME in the pulled reports."


def test_over_amounts_keep_their_space():
    # Regression: "Over $50,000,000" used to come out as "Over$50,000,000" (all spaces were dropped).
    text = "Acme Inc. (ACME) [ST] P 01/02/2026 01/03/2026 Over $50,000,000"
    [trade] = report_data.parse_trades(text, {"ACME"})
    assert trade["amount"] == "Over $50,000,000"
    assert report_data.amount_bounds(trade["amount"]) == (50_000_000, None)


@pytest.mark.parametrize(
    ("amount", "bounds"),
    [("$1,001 - $15,000", (1001, 15000)), ("Over $1,000,000", (1_000_000, None)), ("$1,001", None), ("", None)],
)
def test_amount_bounds(amount, bounds):
    assert report_data.amount_bounds(amount) == bounds


def test_build_trades_skips_impossible_dates_and_trades_after_filing(caplog):
    text = (
        "Acme (ACME) [ST] P 02/30/2026 02/30/2026 $1,001 - $15,000 "  # no Feb 30
        "Acme (ACME) [ST] S 03/01/2026 03/01/2026 $1,001 - $15,000 "  # after the filing date below
        "Acme (ACME) [ST] P 01/02/2026 01/02/2026 $1,001 - $15,000"
    )
    trades = report_data.build_trades([(text, {"filing_date": "2/1/2026", "doc_id": "7"})], {"ACME"})
    assert [t["trade_date"] for t in trades] == ["2026-01-02"]
    assert "bad trade date '02/30/2026'" in caplog.text
    assert "traded 2026-03-01 after it was filed 2026-02-01" in caplog.text


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (2.5e12, "$2.5T"),
        (-391_035_000_000, "-$391.0B"),
        (15_000_000, "$15.0M"),
        (999_999.994, "$999,999.99"),
        (0, "$0.00"),
    ],
)
def test_fmt_usd_picks_the_unit(value, text):
    assert report_data.fmt_usd(value) == text


@pytest.mark.parametrize(
    ("key", "value", "text"),
    [("net_margin", 24.35, "24.4%"), ("eps_diluted", -1.234, "-$1.23"), ("revenue", 1e9, "$1.0B")],
)
def test_fmt_value_by_metric(key, value, text):
    assert report_data.fmt_value(key, value) == text


def test_metric_series_without_any_facts_is_empty():
    assert report_data.metric_series(xbrl({}), ["Revenues"], "USD") == []


def test_metric_series_prefers_the_concept_with_the_newest_year():
    data = xbrl(
        {
            "SalesRevenueNet": {"USD": [fact("2017-01-01", "2017-12-31", 50, "2018-02-01")]},
            "Revenues": {"USD": [fact("2024-01-01", "2024-12-31", 120, "2025-02-01")]},
        }
    )
    series = report_data.metric_series(data, ["SalesRevenueNet", "Revenues"], "USD")
    assert series == [{"fy": "FY2024", "end": "2024-12-31", "value": 120}]


def test_build_report_kpis_flags_and_trades():
    trades = [
        {"ticker": "ACME", "trade_date": "2026-01-05"},
        {"ticker": "OTHER", "trade_date": "2026-01-06"},
    ]
    report = report_data.build_report("ACME", xbrl_facts(), "https://x/xbrl", trades, "https://x/10k")
    assert report["company"] == "Acme Inc." and report["fiscal_year"] == "FY2025"
    kpis = {k["key"]: k for k in report["kpis"]}
    assert list(kpis) == ["revenue", "net_margin", "operating_cash_flow", "eps_diluted"]
    assert kpis["revenue"]["value"] == "$410.0B" and kpis["revenue"]["change"] == "+5%"
    assert kpis["net_margin"]["series"] == pytest.approx([20.0, 25.0, 24.3, 23.6, 24.4])
    assert kpis["net_margin"]["change"] == "+0.8 pts"
    assert kpis["eps_diluted"]["value"] == "$6.40"
    assert report["flags"][0].startswith("Revenue fell 3% in FY2023")
    assert report["trades"] == [trades[0]]
    assert report["sources"] == {"xbrl": "https://x/xbrl", "ten_k": "https://x/10k"}


def test_build_report_for_a_company_with_no_numbers():
    report = report_data.build_report("NEW", xbrl({}), None, [])
    assert report["kpis"] == [] and report["fiscal_year"] is None and report["flags"] == []
    assert report_data.facts_text(report).endswith("Declines: none in these years.")


def test_kpi_change_is_none_when_the_base_year_was_a_loss():
    data = xbrl(
        {
            "Revenues": {
                "USD": [
                    fact("2023-01-01", "2023-12-31", 100, "2024-02-01"),
                    fact("2024-01-01", "2024-12-31", 110, "2025-02-01"),
                ]
            },
            "NetCashProvidedByUsedInOperatingActivities": {
                "USD": [
                    fact("2023-01-01", "2023-12-31", -5, "2024-02-01"),
                    fact("2024-01-01", "2024-12-31", 8, "2025-02-01"),
                ]
            },
        }
    )
    kpis = {k["key"]: k for k in report_data.build_report("ACME", data, None, [])["kpis"]}
    assert kpis["operating_cash_flow"]["change"] is None
    assert kpis["revenue"]["change"] == "+10%"


def test_trades_text_lists_at_most_ten_trades():
    trade = {
        "member": "Ann Lee",
        "type": "Buy",
        "ticker": "ACME",
        "trade_date": "2026-01-05",
        "amount": "$1,001 - $15,000",
        "days_to_disclose": 15,
    }
    text = report_data.trades_text({"ticker": "ACME", "trades": [trade] * 12})
    assert text.splitlines() == ["Ann Lee: buy of ACME on 2026-01-05, $1,001 - $15,000, disclosed 15 days later."] * 10
