import json

import pytest

import cli


def metrics(f1, wrong=0.05):
    return {"test": {"f1": f1, "wrong_ticker_rate": wrong}}


@pytest.mark.parametrize(
    "new, current, promote",
    [
        (metrics(0.80), metrics(0.85), False),
        (metrics(0.86), metrics(0.85), True),
        (metrics(0.85), metrics(0.85), True),
        (metrics(0.90, wrong=0.20), metrics(0.85, wrong=0.05), False),  # better F1 but many more wrong tickers
        (metrics(0.50), None, True),
    ],
)
def test_should_promote(new, current, promote):
    assert cli.should_promote(new, current)[0] is promote


def test_min_f1_floor():
    assert cli.should_promote(metrics(0.2), None, min_f1=0.5)[0] is False


def test_promote_writes_pointer(tmp_path):
    for name, f1 in [("old", 0.8), ("new", 0.9)]:
        (tmp_path / name).mkdir()
        (tmp_path / name / "metrics.json").write_text(json.dumps(metrics(f1)))
    pointer = tmp_path / "production.json"
    pointer.write_text(json.dumps({"model_uri": str(tmp_path / "old")}))
    cli.main(
        [
            "promote",
            "--candidate",
            str(tmp_path / "new"),
            "--pointer",
            str(pointer),
            "--decision-out",
            str(tmp_path / "d"),
        ]
    )
    assert json.loads(pointer.read_text())["model_uri"] == str(tmp_path / "new")
    assert (tmp_path / "d").read_text() == "true"
    assert cli.resolve_model_uri(str(pointer)) == str(tmp_path / "new")


def test_extract_dataset_predict_end_to_end(tmp_path, monkeypatch, rules):
    """The pipeline's CPU steps chained on the real PTR fixture (no model: rule backend)."""
    import shutil
    from pathlib import Path

    corpus = tmp_path / "corpus" / "2026"
    corpus.mkdir(parents=True)
    shutil.copy(Path(__file__).parent / "fixtures" / "20035146.pdf", corpus)
    trades = tmp_path / "trades.jsonl"
    cli.main(["extract", "--corpus", str(tmp_path / "corpus"), "--out", str(trades)])
    assert len(trades.read_text().splitlines()) == 10
    cli.main(["dataset", "--trades", str(trades), "--out-dir", str(tmp_path / "ds")])
    assert (tmp_path / "ds" / "summary.json").exists()

    monkeypatch.setattr("trade_matcher.predict.RuleMatcher", lambda: rules)
    out = tmp_path / "pred.jsonl"
    cli.main(["predict", "--trades", str(trades), "--out", str(out), "--latest-pointer", str(tmp_path / "latest.txt")])
    rows = [json.loads(line) for line in out.read_text().splitlines()]
    assert {r["ticker"] for r in rows} == {"GOOGL", "AVGO", "FITB", "KR", "MPC", "MSFT"}
    assert (tmp_path / "latest.txt").read_text() == str(out)
