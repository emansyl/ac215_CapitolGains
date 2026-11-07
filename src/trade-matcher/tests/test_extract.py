from pathlib import Path

import pytest

from trade_matcher.extract import clean_lines, extract_trades, parse_rows, to_iso

FIXTURES = Path(__file__).parent / "fixtures"

# What pypdf returns for an electronic PTR: label lines contain NUL bytes, rows wrap across lines.
RAW = (
    "Name: Hon. Test Member\nStatus: Member\nState/District:OH02\n"
    "ID Owner Asset Transaction\nType\nDate Notification\nDate\nAmount Cap.\nGains >\n$200?\n"
    "Alphabet Inc. - Class A Common\nStock (GOOGL) [ST]\nP 07/17/202608/06/2026$1,001 - $15,000\n"
    "F\x00\x00 S\x00\x00: New\n"
    "SP Berkshire Hathaway Inc. New (BRK.B) [ST]\nS (partial) 07/24/202608/06/2026$15,001 -\n$50,000\n"
    "F\x00\x00 S\x00\x00: New\n"
    "US Treasury Bill 0% 12/31/2026 [GS] P 07/01/2026 07/20/2026 Over $1,000,000\n"
    "Filing ID #20035146"
)


def test_label_lines_are_dropped():
    assert "\x00" not in clean_lines(RAW)


def test_parse_rows_fields():
    rows = parse_rows(RAW, {"doc_id": "1", "member": "Test Member"})
    assert [r.asset_text for r in rows] == [
        "Alphabet Inc. - Class A Common Stock (GOOGL)",
        "Berkshire Hathaway Inc. New (BRK.B)",
        "US Treasury Bill 0% 12/31/2026",
    ]
    googl, brk, tbill = rows
    assert (googl.asset_type_code, googl.txn_type, googl.trade_date, googl.notification_date) == (
        "ST",
        "P",
        "2026-07-17",
        "2026-08-06",
    )
    assert googl.amount_range == "$1,001 - $15,000"
    assert brk.owner == "SP" and brk.txn_type == "S (partial)" and brk.amount_range == "$15,001 - $50,000"
    assert tbill.asset_type_code == "GS" and tbill.amount_range == "Over $1,000,000"


def test_description_text_is_not_glued_to_the_asset():
    text = (
        "He failed to notify me of these transactions and it wasn't discovered until I reconciled our holdings "
        "for my 2024 Financial Disclosure. SP Amgen Inc. - Common Stock (AMGN) [ST] P 01/02/2025 01/20/2025 $1,001 - $15,000"
    )
    (row,) = parse_rows(text)
    assert row.asset_text == "Amgen Inc. - Common Stock (AMGN)" and row.owner == "SP"


@pytest.mark.parametrize("value, expected", [("01/09/2026", "2026-01-09"), ("13/45/2026", None)])
def test_to_iso(value, expected):
    assert to_iso(value) == expected


def test_real_electronic_ptr():
    rows = extract_trades(FIXTURES / "20035146.pdf", {"doc_id": "20035146"})
    tickers = [r.asset_text.rsplit("(", 1)[-1].rstrip(")") for r in rows]
    assert tickers[:3] == ["GOOGL", "AVGO", "FITB"]
    assert len(rows) == 10 and all(r.asset_type_code == "ST" for r in rows)


def test_scanned_or_unreadable_pdf_returns_no_rows(tmp_path):
    bad = tmp_path / "scanned.pdf"
    bad.write_bytes(b"%PDF-1.4 not really a pdf")
    assert extract_trades(bad) == []
