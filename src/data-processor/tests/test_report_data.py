"""Run with: uv run pytest (from src/data-processor). The report numbers are plain Python, so they're tested exactly."""

import report_data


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
