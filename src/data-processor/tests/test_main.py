"""The processor's entrypoint on the fixture data/raw folder, with Postgres and the embedder faked (conftest.py)."""

import json
import runpy

import pytest
import requests

import preprocess
from tests.conftest import SNAPSHOT, FakeEmbedder


@pytest.mark.smoke
def test_main_loads_reports_and_chunks_end_to_end(processed, embedder):
    assert set(processed.reports) == {"ACME"}
    ticker, company, report_json, facts, trades, version = processed.reports["ACME"]
    report = json.loads(report_json)
    assert (ticker, company, version) == ("ACME", "Acme Inc.", SNAPSHOT)
    assert report["fiscal_year"] == "FY2025"
    assert "Revenue fell 3% in FY2023" in facts
    assert "Ann Lee: buy of ACME on 2026-01-05, $1,001 - $15,000, disclosed 15 days later." in trades

    sections = {(c[0], c[2], c[4]) for c in processed.chunks}
    assert sections == {
        ("ptr", "house/ptr-pdfs/2026/100.pdf", None),
        ("10-K", "10k/ACME/2025-09-27.htm", "Item 1"),
        ("10-K", "10k/ACME/2025-09-27.htm", "Item 1A"),
        ("10-K", "10k/ACME/2025-09-27.htm", "Item 7"),
    }
    assert processed.indexed
    assert all(len(batch) <= preprocess.BATCH_SIZE for batch in embedder.batches)
    assert sum(map(len, embedder.batches)) == len(processed.chunks)


@pytest.mark.integration
def test_second_run_on_the_same_snapshot_skips_embedding(processed, embedder):
    chunks = list(processed.chunks)
    embedder.batches.clear()
    preprocess.main()
    assert embedder.batches == []
    assert processed.chunks == chunks
    assert set(processed.reports) == {"ACME"}  # reports are rebuilt every run


@pytest.mark.integration
@pytest.mark.parametrize("change", ["refresh", "processing_version"])
def test_refresh_or_new_chunking_rebuilds(processed, embedder, monkeypatch, change):
    if change == "refresh":
        monkeypatch.setenv("REFRESH", "1")
    else:
        monkeypatch.setattr(preprocess, "PROCESSING_VERSION", "next-chunking")
    embedder.batches.clear()
    preprocess.main()
    assert embedder.batches
    expected = "next-chunking" if change == "processing_version" else preprocess.PROCESSING_VERSION
    assert {c[8] for c in processed.chunks} == {expected}


@pytest.mark.integration
def test_failed_embedding_keeps_the_previous_tables(processed, monkeypatch):
    before = processed.state()
    monkeypatch.setenv("REFRESH", "1")
    monkeypatch.setattr(preprocess.requests, "post", FakeEmbedder(fail_after=1).post)
    with pytest.raises(RuntimeError, match="embedder went away"):
        preprocess.main()
    assert processed.state() == before


@pytest.mark.integration
def test_invalid_report_is_skipped_with_a_warning(raw_data, fake_db, embedder, monkeypatch, caplog):
    monkeypatch.setattr(preprocess.report_data, "report_problems", lambda report: ["fiscal years out of order"])
    preprocess.main()
    assert fake_db.reports == {}
    assert "skipping report ACME: fiscal years out of order" in caplog.text
    assert fake_db.chunks  # the chunks still load


@pytest.mark.unit
def test_auth_headers_only_ask_the_metadata_server_on_gcp(monkeypatch):
    monkeypatch.delenv("USE_GCP_AUTH", raising=False)
    assert preprocess.auth_headers() == {}

    calls = []

    def fake_get(url, params, headers, timeout):
        calls.append((url, params, headers))
        return type("Resp", (), {"text": "id-token"})()

    monkeypatch.setenv("USE_GCP_AUTH", "1")
    monkeypatch.setattr(preprocess.requests, "get", fake_get)
    assert preprocess.auth_headers() == {"Authorization": "Bearer id-token"}
    [(url, params, headers)] = calls
    assert url.startswith("http://metadata.google.internal/")
    assert params == {"audience": preprocess.EMBEDDER_URL}
    assert headers == {"Metadata-Flavor": "Google"}


@pytest.mark.unit
def test_embed_raises_on_http_errors(monkeypatch):
    def fake_post(url, json, headers, timeout):
        resp = requests.Response()
        resp.status_code, resp.url = 503, url
        return resp

    monkeypatch.delenv("USE_GCP_AUTH", raising=False)
    monkeypatch.setattr(preprocess.requests, "post", fake_post)
    with pytest.raises(requests.HTTPError):
        preprocess.embed(["text"])


@pytest.mark.integration
def test_documents_reads_the_newest_10k_and_every_ptr(raw_data):
    docs = list(preprocess.documents())
    assert [(d[0], d[1], d[2].name, d[3]) for d in docs] == [
        ("ptr", None, "100.pdf", None),
        ("10-K", "ACME", "2025-09-27.htm", "Item 1"),
        ("10-K", "ACME", "2025-09-27.htm", "Item 1A"),
        ("10-K", "ACME", "2025-09-27.htm", "Item 7"),
    ]
    assert "(ACME) [ST]" in docs[0][4]
    assert "Acme 2025 makes widgets" in docs[1][4]


@pytest.mark.smoke
def test_module_runs_as_a_script(raw_data, fake_db, embedder, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(raw_data))
    runpy.run_path(preprocess.__file__, run_name="__main__")
    assert {c[7] for c in fake_db.chunks} == {SNAPSHOT}
