"""Run with: uv run pytest (from src/data-processor). No database or embedder needed."""

import json

import pytest

import preprocess
from preprocess import WORDS_PER_CHUNK, chunk, html_text, newest
from tests.conftest import PTR_LINES, make_pdf

pytestmark = pytest.mark.unit


def test_chunk_sizes():
    words = [f"w{i}" for i in range(WORDS_PER_CHUNK * 2 + 5)]
    pieces = chunk(" ".join(words))
    assert [len(p.split()) for p in pieces] == [WORDS_PER_CHUNK, WORDS_PER_CHUNK, 5]


def test_chunk_removes_nul_characters():
    assert chunk("a\x00b c") == ["a b c"]  # Postgres rejects NUL in text


def test_chunk_empty_text():
    assert chunk("   ") == []


def test_html_text_strips_tags_scripts_and_hidden_xbrl(tmp_path):
    page = tmp_path / "10k.htm"
    page.write_text(
        "<html><ix:header>HIDDEN XBRL</ix:header><script>var x</script>"
        "<p>Net sales &amp; revenue</p><div>grew</div></html>"
    )
    words = html_text(page).split()
    assert words == ["Net", "sales", "&", "revenue", "grew"]


def test_newest_picks_latest_fiscal_years():
    paths = ["10k/AAPL/2023-09-30.htm", "10k/AAPL/2025-09-27.htm", "10k/AAPL/2024-09-28.htm"]
    assert newest(paths, 1) == ["10k/AAPL/2025-09-27.htm"]
    assert newest(paths, 2) == ["10k/AAPL/2024-09-28.htm", "10k/AAPL/2025-09-27.htm"]


def test_read_manifest(tmp_path, monkeypatch):
    (tmp_path / "manifest.json").write_text(
        json.dumps({"snapshot_id": "abc123", "files": [{"path": "xbrl/AAPL.json", "source_url": "https://x"}]})
    )
    monkeypatch.setattr(preprocess, "DATA", tmp_path)
    snapshot, files = preprocess.read_manifest()
    assert snapshot == "abc123"
    assert files["xbrl/AAPL.json"]["source_url"] == "https://x"


def test_sections_skips_table_of_contents_and_cross_references():
    filler = " ".join(["word"] * 300)
    text = (
        "Item 1. Business Item 1A. Risk Factors Item 7. Management’s Discussion Item 8. Financial Statements "
        f"Item 1. Business We sell widgets. {filler} See Item 1A. Risk Factors on pages 9-31. "
        f"Item 1A. Risk Factors Demand may fall. {filler} Item 1B. Unresolved Staff Comments None "
        f"Item 7. Management’s Discussion and Analysis Revenue grew. {filler} Item 7A. Quantitative stuff"
    )
    found = preprocess.sections(text)
    assert list(found) == ["1", "1A", "7"]
    assert found["1"].startswith("Item 1. Business We sell widgets")
    assert found["1A"].startswith("Item 1A. Risk Factors Demand may fall")
    assert found["7"].startswith("Item 7. Management’s Discussion and Analysis Revenue grew")


def test_sections_handles_split_titles_and_drops_short_pointers():
    filler = " ".join(["word"] * 300)
    # Microsoft's HTML splits words ("B USINESS"); JPMorgan's Item 7 is only a pointer to another page.
    text = (
        f"ITEM 1. B USINESS GENERAL {filler} ITEM 2. PROPERTIES x "
        "Item 7. Management’s Discussion and Analysis appears on pages 50-150. Item 7A. Quantitative x"
    )
    assert list(preprocess.sections(text)) == ["1"]


def test_pdf_text_reads_the_text_layer(tmp_path):
    path = tmp_path / "ptr.pdf"
    path.write_bytes(make_pdf(PTR_LINES))
    text = preprocess.pdf_text(path)
    assert "(ACME) [ST]" in text and "Over $50,000,000" in text


def test_sections_drops_an_item_with_no_later_heading():
    filler = " ".join(["word"] * 300)
    assert preprocess.sections(f"Item 1. Business {filler}") == {}


def test_setup_logging_creates_the_log_folder(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    preprocess.setup_logging()
    assert (tmp_path / "logs").is_dir()
