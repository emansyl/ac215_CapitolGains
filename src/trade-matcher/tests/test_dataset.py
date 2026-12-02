import pytest

from tests.conftest import make_examples
from trade_matcher.dataset import NONE, build, label_rows, read_jsonl, split

pytestmark = pytest.mark.unit


def trades():
    rows = [
        {"asset_text": "Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"},
        {"asset_text": "Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"},  # duplicate
        {"asset_text": "US Treasury Bill 0% 12/31/2026", "asset_type_code": "GS"},
        {"asset_text": "QQQ ETF", "asset_type_code": "OT"},  # ambiguous: not labeled
        {"asset_text": "Some Private Company", "asset_type_code": "ST"},  # stock, no ticker: not labeled
    ]
    return rows + [
        {"asset_text": f"Company{i} Inc (C{chr(65 + i % 26)}{chr(65 + i // 26)})", "asset_type_code": "ST"}
        for i in range(60)
    ]


def test_labels_hide_the_ticker_and_dedupe():
    labeled, unlabeled = label_rows(trades())
    apple = [e for e in labeled if e["label"] == "AAPL"]
    assert len(apple) == 1 and apple[0]["input"] == "Apple Inc. - Common Stock"
    assert any(e["label"] == NONE and e["asset_type_code"] == "GS" for e in labeled)
    assert {u["asset_text"] for u in unlabeled} == {"QQQ ETF", "Some Private Company"}


def test_ocr_rows_are_never_training_labels():
    # Even with a printed ticker, OCR text is noisy: it is predicted, not learned from.
    labeled, unlabeled = label_rows([{"asset_text": "GE Vernova LLC (GEV)", "asset_type_code": None, "ocr": True}])
    assert labeled == [] and unlabeled == [{"asset_text": "GE Vernova LLC (GEV)", "asset_type_code": None}]


def test_split_has_no_company_in_two_splits():
    splits = split(make_examples(n_companies=80))
    groups = {name: {e["group"] for e in rows} for name, rows in splits.items()}
    assert not groups["train"] & groups["test"]
    assert not groups["train"] & groups["val"]
    assert not groups["val"] & groups["test"]
    assert all(splits.values()), "every split gets some rows"


def test_split_is_deterministic():
    a, b = split(make_examples(40), seed=7), split(make_examples(40), seed=7)
    assert a == b
    assert split(make_examples(40), seed=8) != a


def test_build_writes_files_and_version(tmp_path):
    summary = build(trades(), tmp_path)
    assert len(summary["dataset_version"]) == 12
    total = sum(len(read_jsonl(tmp_path / f"{s}.jsonl")) for s in ("train", "val", "test"))
    assert total == summary["n_train"] + summary["n_val"] + summary["n_test"] == 62
    assert build(trades(), tmp_path / "again")["dataset_version"] == summary["dataset_version"]


def test_build_with_candidates_reports_recall(tmp_path, rules):
    rows = [
        {"asset_text": "Apple Inc. - Common Stock (AAPL)", "asset_type_code": "ST"},
        {"asset_text": "US Treasury Bill", "asset_type_code": "GS"},
    ]
    summary = build(rows, tmp_path, matcher=rules)
    assert summary["candidate_recall_at_5"] == 1.0
    examples = (
        read_jsonl(tmp_path / "train.jsonl") + read_jsonl(tmp_path / "val.jsonl") + read_jsonl(tmp_path / "test.jsonl")
    )
    by_label = {e["label"]: e for e in examples}
    assert by_label["AAPL"]["candidates"][0]["ticker"] == "AAPL"
    assert by_label["NONE"]["candidates"] == []
