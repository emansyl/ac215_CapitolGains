import pytest

from trade_matcher.rules import explicit_ticker, mask_ticker

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    "text, ticker",
    [
        ("Apple Inc. - Common Stock (AAPL)", "AAPL"),
        ("Berkshire Hathaway Inc. New (BRK.B)", "BRK.B"),
        ("Brown-Forman (BF-B)", "BF.B"),
        ("Microsoft Corp (Owner: JT)", None),
        ("Some Fund (SP) (DC)", None),
        ("iShares Bitcoin Trust ETF (IBIT)", "IBIT"),
        ("", None),
    ],
)
def test_explicit_ticker(text, ticker):
    assert explicit_ticker(text) == ticker


def test_mask_removes_only_the_ticker():
    assert mask_ticker("Apple Inc. - Common Stock (AAPL)") == "Apple Inc. - Common Stock"


@pytest.mark.parametrize(
    "text, code, ticker, unsure, method",
    [
        ("SP Apple Inc. - Common Stock (AAPL)", "ST", "AAPL", False, "explicit"),
        ("US Treasury Bill 0% 12/31/2026", "GS", None, False, "rules"),
        ("Bitcoin", "CT", None, False, "rules"),
        ("Apple Inc. - Common Stock", "ST", "AAPL", True, "rules"),  # name match: right, but flagged
        ("NVIDIA Corporation - Common Stock", "ST", "NVDA", True, "rules"),
        ("Acme Widgets Holdings LLC", "ST", None, True, "rules"),  # unknown company: no guess
        ("", "ST", None, True, "rules"),
    ],
)
def test_rule_matcher(rules, text, code, ticker, unsure, method):
    m = rules.match(text, code)
    assert (m.ticker, m.unsure, m.method) == (ticker, unsure, method)


def test_baseline_mode_ignores_the_written_ticker(rules):
    """Evaluation hides the ticker; use_explicit=False makes sure the baseline can't peek either."""
    m = rules.match("Kroger Company (KR)", "ST", use_explicit=False)
    assert m.method == "rules" and m.ticker == "KR"


def test_candidates_put_the_right_company_first(rules):
    cands = rules.candidates("Fifth Third Bancorp - Common Stock (FITB)")
    assert cands[0]["ticker"] == "FITB" and len(cands) <= 5
    assert rules.candidates("") == []
