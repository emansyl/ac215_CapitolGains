"""The real fine-tuned model on the golden set. Skipped unless TM_REAL_MODEL_DIR points at a trained run folder:

    TM_REAL_MODEL_DIR=../../outputs/trade-matcher/rag-v1 uv run pytest -m realweights

Needs the base model (Qwen2.5-0.5B-Instruct at the pinned revision in serving.json) in the Hugging Face cache or
network access to download it. The shortlist comes from the golden SEC slice, or from the full SEC list if
TM_SEC_TICKERS points at a company_tickers.json. MS3 measured 97.7% sure-accuracy and F1 0.84 on the test split.
"""

import os

import pytest

from trade_matcher.evaluate import evaluate
from trade_matcher.predict import TradeMatcher
from trade_matcher.rules import RuleMatcher, sec_companies

pytestmark = [pytest.mark.realweights, pytest.mark.acceptance, pytest.mark.quality]

MIN_SURE_ACCURACY = 0.95
MIN_F1 = 0.80


@pytest.fixture(scope="module")
def real_matcher(golden_rules):
    sec = os.environ.get("TM_SEC_TICKERS")
    matcher = TradeMatcher(RuleMatcher(sec_companies(sec)) if sec else golden_rules)
    matcher.load_model(os.environ["TM_REAL_MODEL_DIR"])  # int8 by default, as served (MODEL_QUANTIZE=none to skip)
    return matcher


def test_real_model_is_accurate_when_sure(real_matcher, golden_rows):
    """As a reader, what the site states as fact (no "(?)") is right at least 95% of the time."""
    results = real_matcher.match_many(
        [{"asset_text": r["input"], "asset_type_code": r["asset_type_code"]} for r in golden_rows]
    )
    by_input = {r["input"]: m for r, m in zip(golden_rows, results)}

    def predict(ex):
        m = by_input[ex["input"]]
        return m.ticker, m.unsure

    metrics, rows = evaluate(predict, golden_rows)
    print({k: metrics[k] for k in ("f1", "precision", "recall", "sure_coverage", "sure_accuracy")})
    assert real_matcher.backend == "finetuned"
    assert metrics["sure_accuracy"] is not None and metrics["sure_accuracy"] >= MIN_SURE_ACCURACY, rows
    assert metrics["f1"] >= MIN_F1, [r for r in rows if not r["correct"]]
