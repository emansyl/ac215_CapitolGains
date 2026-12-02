"""The gs:// code paths (training outputs, production.json, predictions), W&B baseline logging, Secret Manager and the SEC
download, run against in-memory fakes. Same code as on Vertex AI / Cloud Run, no network or credentials."""

import json
import os
import sys
import types
from pathlib import Path

import pytest

import cli
from tests.conftest import FIXTURES
from trade_matcher import api, storage
from trade_matcher.rules import sec_companies

pytestmark = pytest.mark.integration


class FakeBlob:
    def __init__(self, store, bucket, name):
        self.store, self.key, self.name = store, (bucket, name), name

    def upload_from_string(self, text):
        self.store[self.key] = text.encode() if isinstance(text, str) else text

    def upload_from_filename(self, path):
        self.store[self.key] = Path(path).read_bytes()

    def exists(self):
        return self.key in self.store

    def download_as_bytes(self):
        if self.key not in self.store:
            raise FileNotFoundError(f"gs://{self.key[0]}/{self.name}")  # google.api_core NotFound stand-in
        return self.store[self.key]

    def download_as_text(self):
        return self.download_as_bytes().decode()

    def download_to_filename(self, path):
        Path(path).write_bytes(self.download_as_bytes())


class FakeBucket:
    def __init__(self, store, name):
        self.store, self.name = store, name

    def blob(self, name):
        return FakeBlob(self.store, self.name, name)


@pytest.fixture
def gcs(monkeypatch):
    """An in-memory bucket store behind `from google.cloud import storage`. Returns {(bucket, name): bytes}."""
    import google.cloud

    store: dict = {}

    class Client:
        def bucket(self, name):
            return FakeBucket(store, name)

        def list_blobs(self, bucket, prefix=""):
            return [FakeBlob(store, b, n) for (b, n) in sorted(store) if b == bucket and n.startswith(prefix)]

    fake = types.ModuleType("google.cloud.storage")
    fake.Client = Client
    monkeypatch.setitem(sys.modules, "google.cloud.storage", fake)
    monkeypatch.setattr(google.cloud, "storage", fake, raising=False)
    return store


def test_folders_round_trip_through_gcs(gcs, tmp_path):
    src = tmp_path / "run"
    (src / "adapter").mkdir(parents=True)
    (src / "adapter" / "weights.bin").write_bytes(b"\x00\x01")
    (src / "metrics.json").write_text("{}")
    storage.upload_dir(src, "gs://models/trade-matcher/runs/r1")
    assert set(gcs) == {
        ("models", "trade-matcher/runs/r1/adapter/weights.bin"),
        ("models", "trade-matcher/runs/r1/metrics.json"),
    }
    out = storage.download_dir("gs://models/trade-matcher/runs/r1/", tmp_path / "down")
    assert (out / "adapter" / "weights.bin").read_bytes() == b"\x00\x01"
    storage.write_text("gs://models/x.txt", "hello")
    assert storage.read_text("gs://models/x.txt") == "hello"


def test_local_upload_to_itself_is_a_no_op(tmp_path):
    (tmp_path / "f").write_text("x")
    storage.upload_dir(tmp_path, str(tmp_path))
    storage.upload_dir(tmp_path, str(tmp_path / "copy"))
    assert (tmp_path / "copy" / "f").read_text() == "x"


def _gs_model(gcs, name, f1, wrong=0.05):
    gcs[("models", f"runs/{name}/metrics.json")] = json.dumps({"test": {"f1": f1, "wrong_ticker_rate": wrong}}).encode()
    return f"gs://models/runs/{name}"


@pytest.mark.quality
def test_promotion_gate_on_gcs(gcs, tmp_path):
    """The pipeline's promote step, with every path on gs:// as on Vertex AI."""
    pointer = "gs://models/production.json"
    decision = tmp_path / "decision"
    served = _gs_model(gcs, "served", 0.84)
    gcs[("models", "production.json")] = json.dumps({"model_uri": served}).encode()
    before = gcs[("models", "production.json")]

    worse = _gs_model(gcs, "worse", 0.80)
    cli.main(
        ["promote", "--candidate", worse, "--pointer", pointer, "--min-f1", "0.75", "--decision-out", str(decision)]
    )
    assert decision.read_text() == "false" and gcs[("models", "production.json")] == before

    better = _gs_model(gcs, "better", 0.88)
    cli.main(
        ["promote", "--candidate", better, "--pointer", pointer, "--min-f1", "0.75", "--decision-out", str(decision)]
    )
    assert decision.read_text() == "true" and storage.resolve_model_uri(pointer) == better


@pytest.mark.quality
def test_promotion_gate_on_gcs_without_a_pointer(gcs, tmp_path):
    decision = tmp_path / "decision"
    first = _gs_model(gcs, "first", 0.81)
    args = [
        "promote",
        "--candidate",
        first,
        "--pointer",
        "gs://models/production.json",
        "--decision-out",
        str(decision),
    ]
    cli.main(args + ["--min-f1", "0.9"])
    assert decision.read_text() == "false" and ("models", "production.json") not in gcs
    cli.main(args + ["--min-f1", "0.75"])
    assert decision.read_text() == "true" and storage.resolve_model_uri("gs://models/production.json") == first


def test_api_loads_predictions_through_the_gcs_pointer(gcs, monkeypatch):
    rows = (FIXTURES / "member_predictions.jsonl").read_bytes()
    gcs[("preds", "run1/trade_matches.jsonl")] = rows
    gcs[("preds", "latest.txt")] = b"gs://preds/run1/trade_matches.jsonl\n"
    api.state.__init__()
    api.load_predictions("gs://preds/latest.txt")
    assert api.state.snapshot.predictions_version == "gs://preds/run1/trade_matches.jsonl"
    assert len(api.state.snapshot.rows) == len(rows.splitlines())
    api.state.__init__()


@pytest.mark.quality
def test_cli_baseline_scores_the_golden_set_and_logs_to_wandb(tmp_path, monkeypatch, golden_rules, golden_rows, capsys):
    """`cli.py baseline` (what the pipeline logs to W&B) on the golden set as test.jsonl, with a fake wandb."""
    logged: list = []

    class Run:
        def finish(self):
            logged.append("finished")

    class Table:
        def __init__(self, columns):
            self.rows = []

        def add_data(self, *row):
            self.rows.append(row)

    fake = types.ModuleType("wandb")
    fake.init = lambda **kw: logged.append(kw) or Run()
    fake.log = logged.append
    fake.Table = Table
    monkeypatch.setitem(sys.modules, "wandb", fake)
    monkeypatch.setattr("trade_matcher.rules.RuleMatcher", lambda: golden_rules)
    (tmp_path / "test.jsonl").write_text("".join(json.dumps(r) + "\n" for r in golden_rows))
    (tmp_path / "summary.json").write_text(json.dumps({"dataset_version": "golden"}))

    cli.main(["baseline", "--data-dir", str(tmp_path)])
    metrics = json.loads(capsys.readouterr().out)
    assert metrics["n"] == len(golden_rows) and metrics["f1"] >= 0.90
    assert logged[0]["job_type"] == "baseline" and logged[-1] == "finished"
    assert any("test/f1" in entry for entry in logged if isinstance(entry, dict))


def test_wandb_key_is_read_from_secret_manager(monkeypatch):
    import google.cloud

    class Client:
        def access_secret_version(self, name):
            assert name == "projects/p/secrets/wandb/versions/latest"
            return types.SimpleNamespace(payload=types.SimpleNamespace(data=b"secret-key\n"))

    fake = types.ModuleType("google.cloud.secretmanager")
    fake.SecretManagerServiceClient = Client
    monkeypatch.setitem(sys.modules, "google.cloud.secretmanager", fake)
    monkeypatch.setattr(google.cloud, "secretmanager", fake, raising=False)
    monkeypatch.delenv("WANDB_API_KEY", raising=False)
    monkeypatch.setenv("WANDB_SECRET", "projects/p/secrets/wandb/versions/latest")
    cli.load_secret_env()
    assert os.environ["WANDB_API_KEY"] == "secret-key"


def test_sec_list_is_downloaded_once_then_cached(tmp_path, monkeypatch):
    calls = []

    class Response:
        content = (FIXTURES / "sec_company_tickers_golden.json").read_bytes()

        def raise_for_status(self):
            pass

    def fake_get(url, headers, timeout):
        calls.append((url, headers["User-Agent"]))
        return Response()

    monkeypatch.setattr("trade_matcher.rules.requests.get", fake_get)
    monkeypatch.setenv("APP_ROOT", str(tmp_path))
    sec_companies.cache_clear()
    try:
        names = sec_companies()
        assert names["apple"] == "AAPL" and names["berkshire hathaway"] == "BRK.B"
        assert (tmp_path / "data" / "raw" / "sec" / "company_tickers.json").exists()
        sec_companies.cache_clear()
        sec_companies()  # second process start: reads the cached file
        assert len(calls) == 1 and calls[0][0].startswith("https://www.sec.gov/")
    finally:
        sec_companies.cache_clear()
