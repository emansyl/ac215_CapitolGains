from pathlib import Path

import pytest

from trade_matcher.extract import clean_lines, extract_trades, parse_rows, to_iso

pytestmark = pytest.mark.unit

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


# ---------- OCR rows (scanned paper PTRs) ----------
# Word boxes as Tesseract returns them for an upright page; no tesseract binary needed for these tests.
def _w(text, left, top, conf=90, width=None, height=30):
    return {"text": text, "left": left, "top": top, "width": width or 14 * len(text), "height": height, "conf": conf}


def _page():
    from_row = lambda top, words: [_w(t, x, top) for t, x in words]
    return (
        from_row(100, [("FULL", 100), ("ASSET", 180), ("NAME", 280)])  # header, no dates
        + from_row(200, [("JT", 40), ("Example:", 100), ("Mega", 240), ("Corp.", 330), ("8/14/12", 900)])
        + from_row(
            300,
            [
                ("JT", 40),
                ("[Invesco", 100),
                ("ETF", 240),
                ("S&P", 310),
                ("Midcap", 380),
                ("XMHQ", 500),
                ("X", 700),
                ("04/16/25", 900),
                ("05/01/25", 1050),
                ("X", 1200),
            ],
        )
        + from_row(
            400,
            [
                ("DC", 40),
                ("GE", 100),
                ("Vernova", 150),
                ("LLC", 290),
                ("(GEV)", 350),
                ("|", 600),
                ("1/27/2025", 900),
                ("1/28/2025", 1050),
            ],
        )
        + [_w("SY", 100, 500, conf=24), _w("aed", 160, 500, conf=24), _w("1/0/50", 900, 500)]  # noise row
    )


def test_ocr_rows_reads_asset_owner_and_dates():
    from trade_matcher.extract import ocr_rows

    rows = ocr_rows(_page(), {"doc_id": "8220902", "member": "Test Member"})
    assert [r.asset_text for r in rows] == ["Invesco ETF S&P Midcap XMHQ", "GE Vernova LLC (GEV)"]
    xmhq, gev = rows
    assert (xmhq.owner, xmhq.trade_date, xmhq.notification_date) == ("JT", "2025-04-16", "2025-05-01")
    assert (gev.owner, gev.trade_date, gev.notification_date) == ("DC", "2025-01-27", "2025-01-28")


def test_ocr_rows_leave_tick_box_fields_empty_and_are_flagged():
    from trade_matcher.extract import ocr_rows

    for r in ocr_rows(_page()):
        assert r.ocr is True
        assert r.txn_type is None and r.amount_range is None and r.asset_type_code is None


def test_ocr_rows_skip_the_sample_row_and_unreadable_noise():
    from trade_matcher.extract import ocr_rows

    texts = " ".join(r.asset_text for r in ocr_rows(_page()))
    assert "Mega Corp" not in texts and "aed" not in texts


def test_two_digit_years():
    assert to_iso("04/16/25") == "2025-04-16"


def test_scanned_pdf_without_ocr_is_skipped(tmp_path, monkeypatch):
    import trade_matcher.extract as ex

    monkeypatch.setattr(ex, "pdf_text", lambda p: "")
    assert ex.extract_trades(tmp_path / "scan.pdf", ocr=False) == []


def test_ocr_rows_fix_owner_misreads_wrapped_names_and_future_years():
    from trade_matcher.extract import ocr_rows

    words = [_w(t, x, 300) for t, x in [("BLOCK,", 100), ("INC.", 230)]]  # first line of a wrapped name
    words += [_w(t, x, 340) for t, x in [("oc", 40), ("CMN", 100), ("CLASS", 180), ("A", 280), ("11/10/2025", 900)]]
    words += [_w(t, x, 500) for t, x in [("pc", 40), ("ORACLE", 100), ("CORPORATION", 230), ("01/23/2028", 900)]]
    words += [_w(t, x, 700) for t, x in [("OC", 40), ("CMIN", 100), ("07/07/2025", 900)]]  # nothing readable
    rows = ocr_rows(words)
    assert [(r.owner, r.asset_text, r.trade_date) for r in rows] == [
        ("DC", "BLOCK, INC. CMN CLASS A", "2025-11-10"),
        ("DC", "ORACLE CORPORATION", None),  # 2028 is a misread: no date rather than a wrong one
    ]
