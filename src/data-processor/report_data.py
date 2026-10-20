"""Deterministic report data: financial numbers from SEC XBRL, year-over-year flags, and House trades.

Nothing here uses a model. Every number on the report page is computed by this file, and the LLM is only
given these numbers to explain, never asked to calculate them.
"""

import re
from datetime import date, datetime
from itertools import pairwise

YEARS = 5  # fiscal years shown on the report page
DECLINE_FLAG = 0.02  # flag a metric that fell by 2% or more year over year
MARGIN_FLAG = 2.0  # flag a net margin that fell by 2 or more percentage points

# For each metric, the XBRL concepts that can hold it. Companies tag the same line differently
# (e.g. JPMorgan reports revenue net of interest expense), so the concept with the most recent data wins.
METRICS = {
    "revenue": (
        "Revenue",
        "USD",
        [
            "RevenuesNetOfInterestExpense",
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "Revenues",
            "SalesRevenueNet",
        ],
    ),
    "net_income": ("Net income", "USD", ["NetIncomeLoss"]),
    "operating_cash_flow": ("Operating cash flow", "USD", ["NetCashProvidedByUsedInOperatingActivities"]),
    "eps_diluted": ("Diluted EPS", "USD/shares", ["EarningsPerShareDiluted"]),
}

TRADE_TYPES = {"P": "Buy", "S": "Sell", "S (partial)": "Sell (partial)", "E": "Exchange"}
# One PTR row as pypdf extracts it, after whitespace is collapsed:
#   "Apple Inc. - Common Stock (AAPL) [ST] S (partial) 01/09/2026 01/09/2026 $100,001 - $250,000"
TRADE_ROW = re.compile(
    r"\(([A-Z][A-Z.]{0,5})\)\s*\[(?:ST|OP)\]\s*(S \(partial\)|P|S|E)\s+"
    r"(\d\d/\d\d/\d{4})\s+(\d\d/\d\d/\d{4})\s+(\$[\d,]+\s*-\s*\$[\d,]+|Over \$[\d,]+)"
)


def _days(start, end):
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def annual_values(xbrl, concept, unit, latest_filing_only=False):
    """{fiscal year end: value} for one concept, from full-year 10-K facts only.
    A 10-K repeats earlier years as comparatives, so for each year end the most recently filed value wins.
    latest_filing_only keeps just the years in the newest 10-K: per-share numbers from older filings are
    not adjusted for later stock splits (NVIDIA's 2024 10-for-1 split would look like a 90% EPS drop)."""
    facts = xbrl["facts"].get("us-gaap", {}).get(concept, {}).get("units", {}).get(unit, [])
    facts = [f for f in facts if f.get("form", "").startswith("10-K") and "start" in f]
    if latest_filing_only and facts:
        newest = max(f["filed"] for f in facts)
        facts = [f for f in facts if f["filed"] == newest]
    best = {}
    for f in facts:
        if not 350 <= _days(f["start"], f["end"]) <= 380:  # skip quarters that 10-Ks also tag
            continue
        if f["end"] not in best or f["filed"] > best[f["end"]]["filed"]:
            best[f["end"]] = f
    return {end: f["val"] for end, f in best.items()}


def metric_series(xbrl, concepts, unit):
    """The last YEARS fiscal years for the first concept that has the most recent year end."""
    candidates = [annual_values(xbrl, c, unit, latest_filing_only=unit.endswith("/shares")) for c in concepts]
    candidates = [c for c in candidates if c]
    if not candidates:
        return []
    latest = max(max(c) for c in candidates)
    values = next(c for c in candidates if max(c) == latest)
    return [{"fy": f"FY{end[:4]}", "end": end, "value": values[end]} for end in sorted(values)[-YEARS:]]


def pct_change(old, new):
    """Fractional change, or None when the base is zero or negative (a % change from a loss is meaningless)."""
    return (new - old) / old if old > 0 else None


def margin_series(revenue, net_income):
    """Net margin (%) for the years that have both revenue and net income."""
    rev = {p["end"]: p["value"] for p in revenue}
    return [
        {"fy": p["fy"], "end": p["end"], "value": round(100 * p["value"] / rev[p["end"]], 1)}
        for p in net_income
        if rev.get(p["end"])
    ]


def fmt_usd(value):
    sign = "-" if value < 0 else ""
    for size, suffix in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(value) >= size:
            return f"{sign}${abs(value) / size:.1f}{suffix}"
    return f"{sign}${abs(value):,.2f}"


def fmt_value(key, value):
    if key == "net_margin":
        return f"{value:.1f}%"
    if key == "eps_diluted":
        return f"{'-' if value < 0 else ''}${abs(value):.2f}"
    return fmt_usd(value)


def yoy_flags(series_by_key, labels):
    """Plain-English flags for every year-over-year decline in the window, newest first.
    This is the "is revenue quietly going down?" check: a 10-K won't always say it, the numbers will."""
    flags = []
    for key, series in series_by_key.items():
        for prev, cur in pairwise(series):
            label, old, new = labels[key], prev["value"], cur["value"]
            if key == "net_margin":
                if old - new >= MARGIN_FLAG:
                    flags.append(
                        (cur["end"], f"{label} fell {old - new:.1f} points in {cur['fy']} ({old:.1f}% to {new:.1f}%)")
                    )
                continue
            if old > 0 and new < 0:
                flags.append(
                    (
                        cur["end"],
                        f"{label} turned negative in {cur['fy']} ({fmt_value(key, old)} to {fmt_value(key, new)})",
                    )
                )
                continue
            change = pct_change(old, new)
            if change is not None and change <= -DECLINE_FLAG:
                flags.append(
                    (
                        cur["end"],
                        f"{label} fell {-change:.0%} in {cur['fy']} ({fmt_value(key, old)} to {fmt_value(key, new)})",
                    )
                )
    return [text for _, text in sorted(flags, key=lambda f: f[0], reverse=True)]


def parse_trades(text, tickers):
    """House PTR rows for the given tickers: (ticker, type, trade date, amount range)."""
    text = " ".join(text.split())
    return [
        {
            "ticker": t,
            "type": TRADE_TYPES[kind],
            "trade_date": traded,
            "amount": amount.replace(" ", "").replace("-", " - "),
        }
        for t, kind, traded, _notified, amount in TRADE_ROW.findall(text)
        if t in tickers
    ]


def us_date_to_iso(value):
    return datetime.strptime(value, "%m/%d/%Y").date().isoformat()


def build_trades(ptrs, tickers):
    """ptrs: (text, manifest entry) per PTR. Days to disclose = filing date - trade date (the STOCK Act allows 45)."""
    trades = []
    for text, meta in ptrs:
        filed = us_date_to_iso(meta["filing_date"])
        for t in parse_trades(text, tickers):
            traded = us_date_to_iso(t["trade_date"])
            trades.append(
                {
                    **t,
                    "trade_date": traded,
                    "filed": filed,
                    "days_to_disclose": _days(traded, filed),
                    "member": meta.get("member"),
                    "doc_id": meta.get("doc_id"),
                    "source_url": meta.get("source_url"),
                }
            )
    return sorted(trades, key=lambda t: t["trade_date"], reverse=True)


def build_report(ticker, xbrl, xbrl_url, trades, ten_k_url=None):
    """Everything the report page shows for one ticker, computed from the raw files."""
    series = {key: metric_series(xbrl, concepts, unit) for key, (_, unit, concepts) in METRICS.items()}
    series["net_margin"] = margin_series(series["revenue"], series["net_income"])
    labels = {key: label for key, (label, _, _) in METRICS.items()} | {"net_margin": "Net margin"}

    kpis = []
    for key in ("revenue", "net_margin", "operating_cash_flow", "eps_diluted"):
        s = series[key]
        if not s:
            continue
        latest = s[-1]["value"]
        change = None
        if len(s) > 1:
            prev = s[-2]["value"]
            if key == "net_margin":
                change = f"{latest - prev:+.1f} pts"
            elif pct_change(prev, latest) is not None:
                change = f"{pct_change(prev, latest):+.0%}"
        kpis.append(
            {
                "key": key,
                "label": labels[key],
                "value": fmt_value(key, latest),
                "change": change,
                "series": [p["value"] for p in s],
                "fy": s[-1]["fy"],
            }
        )

    latest_fy = series["revenue"][-1]["fy"] if series["revenue"] else None
    return {
        "ticker": ticker,
        "company": xbrl.get("entityName"),
        "fiscal_year": latest_fy,
        "kpis": kpis,
        "series": series,
        "labels": labels,
        "flags": yoy_flags(
            {k: series[k] for k in ("revenue", "net_income", "net_margin", "operating_cash_flow", "eps_diluted")},
            labels,
        ),
        "trades": [t for t in trades if t["ticker"] == ticker],
        "sources": {"xbrl": xbrl_url, "ten_k": ten_k_url},
    }


def facts_text(report):
    """The report's numbers as a few short sentences for the LLM prompt, so it repeats exact figures instead of
    calculating them. Kept short on purpose: a long block makes the 1B model copy it back instead of answering."""
    lines = [f"{report['company']} ({report['ticker']}) numbers from SEC XBRL, by fiscal year:"]
    for key in ("revenue", "net_income", "net_margin", "operating_cash_flow", "eps_diluted"):
        s = report["series"].get(key) or []
        if s:
            lines.append(
                f"{report['labels'][key]}: " + ", ".join(f"{p['fy']} {fmt_value(key, p['value'])}" for p in s) + "."
            )
    lines.append("Declines: " + ("; ".join(report["flags"]) if report["flags"] else "none in these years") + ".")
    return "\n".join(lines)


def trades_text(report):
    """The ticker's House trades as one sentence each (only added to the prompt for questions about trading)."""
    if not report["trades"]:
        return f"No House trades of {report['ticker']} in the pulled reports."
    return "\n".join(
        f"{t['member']}: {t['type'].lower()} of {t['ticker']} on {t['trade_date']}, {t['amount']}, "
        f"disclosed {t['days_to_disclose']} days later."
        for t in report["trades"][:10]
    )
