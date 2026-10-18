"""Run with: uv run pytest (from src/data-processor). No database or embedder needed."""

import json

import preprocess
from preprocess import WORDS_PER_CHUNK, chunk, html_text, newest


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
    page.write_text("<html><ix:header>HIDDEN XBRL</ix:header><script>var x</script>"
                    "<p>Net sales &amp; revenue</p><div>grew</div></html>")
    words = html_text(page).split()
    assert words == ["Net", "sales", "&", "revenue", "grew"]


def test_newest_picks_latest_fiscal_years():
    paths = ["10k/AAPL/2023-09-30.htm", "10k/AAPL/2025-09-27.htm", "10k/AAPL/2024-09-28.htm"]
    assert newest(paths, 1) == ["10k/AAPL/2025-09-27.htm"]
    assert newest(paths, 2) == ["10k/AAPL/2024-09-28.htm", "10k/AAPL/2025-09-27.htm"]


def test_read_manifest(tmp_path, monkeypatch):
    (tmp_path / "manifest.json").write_text(json.dumps(
        {"snapshot_id": "abc123", "files": [{"path": "xbrl/AAPL.json", "source_url": "https://x"}]}))
    monkeypatch.setattr(preprocess, "DATA", tmp_path)
    snapshot, files = preprocess.read_manifest()
    assert snapshot == "abc123"
    assert files["xbrl/AAPL.json"]["source_url"] == "https://x"
