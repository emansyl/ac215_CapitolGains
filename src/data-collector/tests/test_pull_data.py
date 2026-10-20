"""Run with: uv run pytest (from src/data-collector). No network needed."""

import os

os.environ.setdefault("APP_ROOT", "/tmp/capitolgains-test")

from pull_data import clean_sec_html, find_tickers, latest_10ks, snapshot_id


def test_find_tickers_only_matches_our_tickers_in_parentheses():
    text = "SP Apple Inc. - Common Stock (AAPL) [ST] ... Microsoft Corporation (MSFT) ... Tesla (TSLA) ... AAPL"
    assert find_tickers(text) == ["AAPL", "MSFT"]


def test_find_tickers_dedupes():
    assert find_tickers("(NVDA) bought, (NVDA) sold") == ["NVDA"]


def test_latest_10ks_skips_amendments_and_keeps_order():
    filings = [
        {"form": "10-Q"},
        {"form": "10-K", "id": 1},
        {"form": "10-K/A"},
        {"form": "10-K", "id": 2},
        {"form": "10-K", "id": 3},
    ]
    assert [f["id"] for f in latest_10ks(filings, n=2)] == [1, 2]


def test_snapshot_id_is_stable_and_order_independent():
    a = [{"path": "xbrl/AAPL.json", "sha256": "aa"}, {"path": "10k/AAPL/2025.htm", "sha256": "bb"}]
    assert snapshot_id(a) == snapshot_id(list(reversed(a)))
    assert len(snapshot_id(a)) == 12


def test_snapshot_id_changes_when_any_file_changes():
    a = [{"path": "xbrl/AAPL.json", "sha256": "aa"}]
    b = [{"path": "xbrl/AAPL.json", "sha256": "ab"}]
    assert snapshot_id(a) != snapshot_id(b)


def test_clean_sec_html_drops_the_rotating_bot_check_script():
    # Two downloads of the same 10-K on different days: only the injected script path differs.
    day1 = '<div>Apple Inc. | 2025 Form 10-K | 58</div><script type="text/javascript"  src="/0aVhYt/d/M/o3xv"></script></body></html>'
    day2 = '<div>Apple Inc. | 2025 Form 10-K | 58</div><script type="text/javascript"  src="/ZKIQkH/5jIN4S/q-x_1"></script></body></html>'
    assert clean_sec_html(day1) == clean_sec_html(day2) == "<div>Apple Inc. | 2025 Form 10-K | 58</div></body></html>"
