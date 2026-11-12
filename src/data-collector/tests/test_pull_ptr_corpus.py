import io
import zipfile

import pull_ptr_corpus as corpus

INDEX = b"""<FinancialDisclosure>
<Member><First>Ann</First><Last>Lee</Last><FilingType>P</FilingType><StateDst>CA01</StateDst><FilingDate>1/2/2026</FilingDate><DocID>100</DocID></Member>
<Member><First>Bob</First><Last>Day</Last><FilingType>O</FilingType><StateDst>TX02</StateDst><FilingDate>1/3/2026</FilingDate><DocID>101</DocID></Member>
</FinancialDisclosure>"""


class Resp:
    def __init__(self, content, status=200):
        self.content, self.status_code = content, status

    def raise_for_status(self):
        assert self.status_code == 200


def index_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("2026FD.xml", INDEX)
    return buf.getvalue()


def test_index_keeps_only_ptrs(monkeypatch):
    monkeypatch.setattr(corpus.requests, "get", lambda url, timeout: Resp(index_zip()))
    rows = corpus.ptr_index(2026)
    assert [r["doc_id"] for r in rows] == ["100"] and rows[0]["member"] == "Ann Lee"


def test_pull_saves_new_pdfs_and_skips_existing(monkeypatch, tmp_path):
    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    calls = []

    def fake_get(url, timeout):
        calls.append(url)
        return Resp(index_zip() if url.endswith(".zip") else b"%PDF-1.4 scanned")

    monkeypatch.setattr(corpus.requests, "get", fake_get)
    entries = corpus.pull_corpus([2026], delay=0)
    assert (tmp_path / "2026" / "100.pdf").exists()
    assert entries[0]["scanned"] is True and entries[0]["path"] == "2026/100.pdf"
    calls.clear()
    corpus.pull_corpus([2026], delay=0)
    assert all(url.endswith(".zip") for url in calls), "second run downloads only the index"


def test_main_keeps_a_manifest_per_snapshot(monkeypatch, tmp_path):
    import json

    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    monkeypatch.setattr(corpus, "CORPUS_MANIFEST", tmp_path / "corpus_manifest.json")
    monkeypatch.setattr(
        corpus.requests, "get", lambda url, timeout: Resp(index_zip() if url.endswith(".zip") else b"%PDF")
    )
    monkeypatch.setattr(corpus, "setup_logging", lambda: None)
    monkeypatch.setenv("PTR_YEARS", "2026")
    corpus.main()
    current = json.loads((tmp_path / "corpus_manifest.json").read_text())
    kept = tmp_path / "manifests" / f"{current['snapshot_id']}.json"
    assert json.loads(kept.read_text()) == current
