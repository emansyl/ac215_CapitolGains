"""Model and data quality gates (Lecture 13): the rule baseline on a hand-labeled golden set, frozen metric values, and
the promotion gate that decides whether a newly trained model replaces the served one.

Golden set (tests/fixtures/golden_set.jsonl, 45 rows): plain names, Inc/Corp/"(The)" variants, share classes
(BRK.B, GOOGL vs GOOG), ADRs, typos, and non-equity rows (Treasuries, munis, a corporate bond, mutual funds, crypto).
The rule baseline scored (2026-12, SEC slice in tests/fixtures/sec_company_tickers_golden.json):

    F1 0.941  precision 0.941  recall 0.941  accuracy 0.933  wrong-ticker rate 0.044  sure accuracy 1.00
    misses: GOOG (returns GOOGL: share classes share one SEC name), ASML (".. New York Registry Shares" scores
    under the cutoff), and an untyped "BlackRock Municipal Bond Fund" fuzzy-matched to BBN (flagged unsure).

The thresholds below are those scores minus a small margin. They are regression guards, not targets: if a change to
rules.py drops below one, the change made matching worse on cases we have checked by hand.
"""

import json

import pytest

import cli
from tests.conftest import FIXTURES
from trade_matcher.evaluate import NONE, evaluate
from trade_matcher.predict import TradeMatcher

pytestmark = pytest.mark.quality

# Golden-set regression guards for the rule baseline (measured value in the comment).
MIN_F1 = 0.90  # 0.941
MIN_PRECISION = 0.90  # 0.941
MIN_RECALL = 0.90  # 0.941
MAX_WRONG_TICKER_RATE = 0.07  # 0.044 (2 of 45)
MIN_SURE_ACCURACY = 1.0  # 1.00: the baseline only says "sure" for type-rule NONEs, which must never be wrong
CATEGORY_MIN_ACCURACY = {
    "plain": 1.0,  # 6/6
    "suffix": 1.0,  # 12/12
    "typo": 1.0,  # 5/5
    "adr": 0.8,  # 5/6 (ASML)
    "share_class": 0.75,  # 4/5 (GOOG)
    "non_equity": 1.0,  # 9/9: typed non-equity rows are always NONE
}


def _baseline(rules):
    def predict(ex):
        m = rules.match(ex["input"], ex["asset_type_code"], use_explicit=False)
        return m.ticker, m.unsure

    return predict


@pytest.fixture(scope="module")
def golden_eval(golden_rules, golden_rows):
    return evaluate(_baseline(golden_rules), golden_rows)


def test_golden_set_is_well_formed(golden_rows):
    assert len(golden_rows) >= 40
    assert len({r["input"] for r in golden_rows}) == len(golden_rows)
    assert {r["category"] for r in golden_rows} >= set(CATEGORY_MIN_ACCURACY)
    assert all("(" not in r["input"] or "(The)" in r["input"] for r in golden_rows)  # tickers are hidden


def test_rule_baseline_meets_golden_thresholds(golden_eval):
    m, _ = golden_eval
    assert m["f1"] >= MIN_F1
    assert m["precision"] >= MIN_PRECISION
    assert m["recall"] >= MIN_RECALL
    assert m["wrong_ticker_rate"] <= MAX_WRONG_TICKER_RATE
    assert m["sure_accuracy"] >= MIN_SURE_ACCURACY


@pytest.mark.parametrize("category, floor", sorted(CATEGORY_MIN_ACCURACY.items()))
def test_rule_baseline_per_category(golden_eval, category, floor):
    _, rows = golden_eval
    hits = [r["correct"] for r in rows if r["category"] == category]
    assert hits and sum(hits) / len(hits) >= floor, [r["input"] for r in rows if r["category"] == category]


def test_non_equity_rows_never_get_a_confident_ticker(golden_eval):
    """Treasuries, munis, mutual funds, a corporate bond and crypto: NONE, or at worst a guess flagged unsure.
    A confident wrong ticker is the worst error for a reader (MS1)."""
    _, rows = golden_eval
    for r in rows:
        if r["label"] == NONE:
            assert r["pred"] == NONE or r["unsure"], r
        if r["category"] == "non_equity":  # typed rows are decided by the asset-type rule: NONE, and sure
            assert r["pred"] == NONE and not r["unsure"], r


def test_corporate_bond_of_a_listed_company_is_not_its_stock(golden_rules):
    """'Apple Inc. 3.85% Notes' names Apple, but a bond is not AAPL stock."""
    m = golden_rules.match("Apple Inc. 3.85% Notes due 05/04/2043", "CS", use_explicit=False)
    assert m.ticker is None and not m.unsure


def test_serving_matcher_never_states_a_guess_as_fact(golden_rules, golden_rows):
    """The API's matcher without a model (rules backend): every ticker it is sure of came from the text itself."""
    matcher = TradeMatcher(golden_rules)
    for row, m in zip(
        golden_rows,
        matcher.match_many([{"asset_text": r["input"], "asset_type_code": r["asset_type_code"]} for r in golden_rows]),
    ):
        if m.ticker is not None:
            assert m.unsure or m.method == "explicit", (row, m)


def test_evaluate_matches_frozen_metrics():
    """Metric definitions are part of the promotion contract: the same predictions must always score the same."""
    rows = [json.loads(line) for line in (FIXTURES / "frozen_predictions.jsonl").read_text().splitlines() if line]
    expected = json.loads((FIXTURES / "frozen_metrics.json").read_text())
    expected.pop("_comment")
    metrics, results = evaluate(lambda ex: (ex["pred"], ex["unsure"]), rows)
    for key, value in expected.items():
        assert metrics[key] == pytest.approx(value, abs=1e-4), key
    assert [r["correct"] for r in results].count(True) == 8


# ---------- promotion gate (cli.py promote, run by the Vertex pipeline with --min-f1) ----------


def _model(tmp_path, name, f1, wrong=0.05):
    folder = tmp_path / name
    folder.mkdir()
    (folder / "metrics.json").write_text(json.dumps({"test": {"f1": f1, "wrong_ticker_rate": wrong}}))
    return str(folder)


def _promote(candidate, pointer, decision, min_f1=None):
    args = ["promote", "--candidate", candidate, "--pointer", str(pointer), "--decision-out", str(decision)]
    cli.main(args + (["--min-f1", str(min_f1)] if min_f1 is not None else []))
    return decision.read_text() == "true"


@pytest.fixture
def served(tmp_path):
    """A production pointer serving a model with test F1 0.84 (rag-v1)."""
    pointer = tmp_path / "production.json"
    pointer.write_text(json.dumps({"model_uri": _model(tmp_path, "served", 0.84), "test": {"f1": 0.84}}))
    return pointer


@pytest.mark.integration
@pytest.mark.parametrize(
    "f1, wrong, min_f1, promoted",
    [
        (0.70, 0.05, 0.75, False),  # below the pipeline's floor
        (0.80, 0.05, 0.75, False),  # above the floor but worse than the served model
        (0.84, 0.05, 0.75, True),  # ties the served model
        (0.90, 0.05, 0.75, True),  # better
        (0.90, 0.20, 0.75, False),  # better F1, many more wrong tickers
        (0.90, 0.05, 0.95, False),  # better than served but under a stricter floor
    ],
)
def test_promotion_gate(tmp_path, served, f1, wrong, min_f1, promoted):
    before = served.read_bytes()
    candidate = _model(tmp_path, "candidate", f1, wrong)
    assert _promote(candidate, served, tmp_path / "decision", min_f1) is promoted
    if promoted:
        assert json.loads(served.read_text()) == {
            "model_uri": candidate,
            "test": {"f1": f1, "wrong_ticker_rate": wrong},
        }
    else:
        assert served.read_bytes() == before  # a refused candidate never moves production.json


@pytest.mark.integration
def test_first_model_is_promoted_when_there_is_no_pointer(tmp_path):
    pointer = tmp_path / "models" / "production.json"
    candidate = _model(tmp_path, "first", 0.80)
    assert _promote(candidate, pointer, tmp_path / "decision", min_f1=0.5)
    assert json.loads(pointer.read_text())["model_uri"] == candidate


@pytest.mark.integration
def test_first_model_below_the_floor_creates_no_pointer(tmp_path):
    pointer = tmp_path / "production.json"
    assert not _promote(_model(tmp_path, "weak", 0.30), pointer, tmp_path / "decision", min_f1=0.5)
    assert not pointer.exists()


@pytest.mark.integration
def test_candidate_without_metrics_is_an_error_not_a_promotion(tmp_path, served):
    before = served.read_bytes()
    (tmp_path / "empty").mkdir()
    with pytest.raises(FileNotFoundError):
        _promote(str(tmp_path / "empty"), served, tmp_path / "decision", min_f1=0.5)
    assert served.read_bytes() == before


@pytest.mark.integration
def test_unreadable_pointer_fails_closed_instead_of_promoting(tmp_path):
    """A pointer that exists but can't be parsed must stop the step, not count as "no production model"."""
    pointer = tmp_path / "production.json"
    pointer.write_text("{not json")
    before = pointer.read_bytes()
    with pytest.raises(json.JSONDecodeError):
        _promote(_model(tmp_path, "candidate", 0.99), pointer, tmp_path / "decision", min_f1=0.5)
    assert pointer.read_bytes() == before


@pytest.mark.integration
def test_served_model_without_metrics_falls_back_to_the_pointers_recorded_metrics(tmp_path):
    """If the served model's metrics.json is gone, the F1 recorded in the pointer still guards production."""
    pointer = tmp_path / "production.json"
    pointer.write_text(json.dumps({"model_uri": str(tmp_path / "gone"), "test": {"f1": 0.84}}))
    before = pointer.read_bytes()
    assert not _promote(_model(tmp_path, "weaker", 0.70), pointer, tmp_path / "decision", min_f1=0.5)
    assert pointer.read_bytes() == before
    assert _promote(_model(tmp_path, "better", 0.90), pointer, tmp_path / "decision", min_f1=0.5)


@pytest.mark.integration
def test_served_model_without_any_metrics_refuses(tmp_path):
    pointer = tmp_path / "production.json"
    pointer.write_text(json.dumps({"model_uri": str(tmp_path / "gone")}))
    with pytest.raises(RuntimeError, match="no metrics"):
        _promote(_model(tmp_path, "candidate", 0.99), pointer, tmp_path / "decision", min_f1=0.5)
