import json

import check_new_ptrs as check
import pytest


def rows(*ids):
    return [{"doc_id": i} for i in ids]


@pytest.mark.unit
def test_decide_counts_only_filings_missing_from_the_last_corpus():
    result = check.decide(rows("1", "2", "3", "3"), known={"1", "9"}, min_new=2)
    assert result["new"] == 2
    assert result["new_doc_ids_sample"] == ["2", "3"]
    assert result["indexed"] == 3
    assert result["retrain"] is True


@pytest.mark.unit
@pytest.mark.parametrize(("new", "expected"), [(24, False), (25, True), (26, True)])
def test_threshold_is_inclusive(new, expected):
    result = check.decide(rows(*map(str, range(new))), known=set(), min_new=25)
    assert result["retrain"] is expected


@pytest.mark.unit
def test_main_reads_manifest_and_writes_github_output(tmp_path, monkeypatch):
    manifest = tmp_path / "corpus_manifest.json"
    manifest.write_text(json.dumps({"snapshot_id": "abc", "files": [{"doc_id": "1"}]}))
    out = tmp_path / "gh_output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    monkeypatch.setattr(check, "ptr_index", lambda year: rows(f"{year}-a", f"{year}-b") + rows("1"))
    result = check.main(["--manifest", str(manifest), "--years", "2025,2026", "--min-new", "4"])
    assert result["new"] == 4
    assert result["last_snapshot"] == "abc"
    assert out.read_text() == "retrain=true\nnew=4\n"


@pytest.mark.unit
def test_missing_manifest_means_everything_is_new(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    monkeypatch.setattr(check, "ptr_index", lambda year: rows("1", "2"))
    result = check.main(["--manifest", str(tmp_path / "absent.json"), "--years", "2026", "--min-new", "3"])
    assert result["new"] == 2
    assert result["retrain"] is False
    assert result["last_snapshot"] is None
