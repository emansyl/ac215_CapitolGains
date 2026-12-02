import pytest

from trade_matcher.evaluate import evaluate, score
from trade_matcher.prompt import build_prompt, parse_output, target

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    "raw, ticker",
    [(" AAPL", "AAPL"), ("brk.b\n", "BRK.B"), (" NONE", None), ("I think it's Apple", None), ("", None)],
)
def test_parse_output(raw, ticker):
    assert parse_output(raw) == ticker


def test_prompt_round_trip():
    prompt = build_prompt("Apple Inc. - Common Stock", "ST")
    assert prompt.endswith("Ticker:") and "stocks" in prompt
    assert parse_output(target("AAPL")) == "AAPL"


def test_score_perfect_and_empty():
    assert score(["A", None], ["A", None])["f1"] == 1.0
    m = score([None, None], ["A", "B"])
    assert m["recall"] == 0 and m["f1"] == 0


def test_wrong_ticker_hurts_precision_and_recall():
    m = score(["A", "X", "C"], ["A", "B", "C"])
    assert m["precision"] == pytest.approx(2 / 3, abs=1e-3)
    assert m["recall"] == pytest.approx(2 / 3, abs=1e-3)
    assert m["wrong_ticker_rate"] == pytest.approx(1 / 3, abs=1e-3)


def test_none_accuracy_counts_only_no_ticker_rows():
    m = score([None, "A", "A"], [None, None, "A"])
    assert m["none_accuracy"] == 0.5


def test_evaluate_rows():
    examples = [{"input": "x", "label": "A"}, {"input": "y", "label": "NONE"}]
    metrics, rows = evaluate(lambda ex: ("A", ex["input"] == "y"), examples)
    assert metrics["n"] == 2 and metrics["unsure_rate"] == 0.5
    assert [r["correct"] for r in rows] == [True, False]


def test_prompt_lists_candidates_when_given():
    prompt = build_prompt("Zions Bancorporation N.A.", "ST", [{"ticker": "ZION", "name": "zions bancorporation"}])
    assert "- ZION: zions bancorporation" in prompt and prompt.endswith("Ticker:")
    assert "Closest" not in build_prompt("Zions", "ST", [])


def test_selective_metrics_count_only_sure_answers():
    m = score(["A", "X", None, "C"], ["A", "B", None, "D"], unsure=[False, True, False, False])
    assert m["sure_coverage"] == 0.75
    assert m["sure_accuracy"] == pytest.approx(2 / 3, abs=1e-3)  # A right, None right, C wrong


def test_failure_breakdown_separates_retrieval_from_selection():
    def ex(label, cands):
        return {"input": label, "label": label, "candidates": [{"ticker": c} for c in cands]}

    examples = [
        ex("AAPL", ["AAPL", "APLE"]),  # listed, right
        ex("MSFT", ["MSFT", "MSTR"]),  # listed, model picks wrong -> selection error
        ex("NSRGY", ["NSRX"]),  # not listed, model misses -> retrieval error
        ex("NONE", []),  # no ticker: not counted
    ]
    answers = {"AAPL": "AAPL", "MSFT": "MSTR", "NSRGY": None, "NONE": None}
    metrics, _ = evaluate(lambda e: (answers[e["input"]], False), examples)
    assert metrics["shortlist_recall"] == round(2 / 3, 4)
    assert metrics["pick_accuracy_listed"] == 0.5
    assert metrics["pick_accuracy_unlisted"] == 0.0
    assert metrics["errors_from_retrieval"] == 0.5
    assert metrics["errors_from_selection"] == 0.5


def test_failure_breakdown_skipped_without_shortlist():
    metrics, _ = evaluate(lambda e: (None, False), [{"input": "x", "label": "NONE"}])
    assert "shortlist_recall" not in metrics
