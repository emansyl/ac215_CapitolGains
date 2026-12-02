import hashlib
import io
import json
import zipfile

import pytest
import requests
from pypdf import PdfWriter

import pull_ptr_corpus as corpus

INDEX = b"""<FinancialDisclosure>
<Member><First>Ann</First><Last>Lee</Last><FilingType>P</FilingType><StateDst>CA01</StateDst><FilingDate>1/2/2026</FilingDate><DocID>100</DocID></Member>
<Member><First>Bob</First><Last>Day</Last><FilingType>O</FilingType><StateDst>TX02</StateDst><FilingDate>1/3/2026</FilingDate><DocID>101</DocID></Member>
<Member><First>Sam</First><Last>Hall</Last><FilingType>P</FilingType><StateDst>NY03</StateDst><FilingDate>1/4/2026</FilingDate><DocID>102</DocID></Member>
</FinancialDisclosure>"""


class Resp:
    def __init__(self, content, status=200):
        self.content, self.status_code = content, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")


def index_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("2026FD.xml", INDEX)
    return buf.getvalue()


@pytest.mark.unit
def test_index_keeps_only_ptrs(monkeypatch):
    monkeypatch.setattr(corpus.requests, "get", lambda url, timeout: Resp(index_zip()))
    rows = corpus.ptr_index(2026)
    assert [r["doc_id"] for r in rows] == ["100", "102"]
    assert rows[0]["member"] == "Ann Lee"


@pytest.mark.unit
def test_index_reports_http_errors(monkeypatch):
    monkeypatch.setattr(corpus.requests, "get", lambda url, timeout: Resp(b"Unavailable", 503))
    with pytest.raises(requests.HTTPError, match="HTTP 503"):
        corpus.ptr_index(2026)


@pytest.mark.integration
def test_pull_saves_new_pdfs_and_skips_existing(monkeypatch, tmp_path):
    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    calls = []

    def fake_get(url, timeout):
        calls.append(url)
        return Resp(index_zip() if url.endswith(".zip") else b"%PDF-1.4 scanned")

    monkeypatch.setattr(corpus.requests, "get", fake_get)
    entries = corpus.pull_corpus([2026], max_ptrs=1, delay=0)
    pdf_path = tmp_path / "2026" / "100.pdf"
    assert pdf_path.read_bytes() == b"%PDF-1.4 scanned"
    assert entries[0]["scanned"] is True
    assert entries[0]["path"] == "2026/100.pdf"
    assert not (tmp_path / "2026" / "102.pdf").exists()

    pdf = PdfWriter()
    pdf.add_blank_page(width=100, height=100)
    pdf.write(pdf_path)
    calls.clear()
    updated_entries = corpus.pull_corpus([2026], max_ptrs=1, delay=0)
    assert calls == [corpus.INDEX_URL.format(year=2026)]
    assert updated_entries[0]["sha256"] == hashlib.sha256(pdf_path.read_bytes()).hexdigest()
    assert updated_entries[0]["scanned"] is True


@pytest.mark.integration
def test_pull_skips_failed_pdf_and_saves_next_report(monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    responses = {
        corpus.INDEX_URL.format(year=2026): Resp(index_zip()),
        corpus.PDF_URL.format(year=2026, doc_id="100"): Resp(b"Missing", 404),
        corpus.PDF_URL.format(year=2026, doc_id="102"): Resp(b"%PDF-1.4 scanned"),
    }
    monkeypatch.setattr(corpus.requests, "get", lambda url, timeout: responses[url])

    entries = corpus.pull_corpus([2026], delay=0)

    assert [entry["doc_id"] for entry in entries] == ["102"]
    assert not (tmp_path / "2026" / "100.pdf").exists()
    assert (tmp_path / "2026" / "102.pdf").is_file()
    assert "skip 100: HTTP 404" in caplog.text


@pytest.mark.smoke
def test_main_keeps_a_manifest_per_snapshot(monkeypatch, tmp_path):
    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    monkeypatch.setattr(corpus, "CORPUS_MANIFEST", tmp_path / "corpus_manifest.json")
    monkeypatch.setattr(
        corpus.requests, "get", lambda url, timeout: Resp(index_zip() if url.endswith(".zip") else b"%PDF")
    )
    monkeypatch.setattr(corpus, "setup_logging", lambda: None)
    monkeypatch.setenv("PTR_YEARS", "2026")
    monkeypatch.setenv("MAX_PTRS", "1")
    corpus.main()
    current = json.loads((tmp_path / "corpus_manifest.json").read_text())
    kept = tmp_path / "manifests" / f"{current['snapshot_id']}.json"
    assert json.loads(kept.read_text()) == current
    assert current["years"] == [2026]
    assert [entry["doc_id"] for entry in current["files"]] == ["100"]
