"""Data quality: the manifests the collector writes (manifest.json and corpus_manifest.json) describe exactly the
files on disk, with sane metadata. Every other service trusts these files to name the data version they used."""

import hashlib
import io
import json
import re
import zipfile
from datetime import date, datetime
from types import SimpleNamespace

import pytest
import requests

import pull_data
import pull_ptr_corpus as corpus
from pull_data import COMPANIES, snapshot_id

pytestmark = pytest.mark.quality

HEX64 = re.compile(r"[0-9a-f]{64}")
TICKER = re.compile(r"^[A-Z.]{1,6}$")
YEAR = date.today().year


def ok(url, content):
    resp = requests.Response()
    resp.url, resp.status_code, resp._content = url, 200, content
    return resp


def index_zip(rows):
    members = "".join(
        f"<Member><First>{first}</First><Last>{last}</Last><FilingType>P</FilingType><StateDst>CA01</StateDst>"
        f"<FilingDate>{filed}</FilingDate><DocID>{doc}</DocID></Member>"
        for doc, first, last, filed in rows
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(f"{YEAR}FD.xml", f"<FinancialDisclosure>{members}</FinancialDisclosure>")
    return buf.getvalue()


@pytest.fixture
def pulled(monkeypatch, tmp_path):
    """Run pull_data.main() against fake SEC and House servers; return the manifest it wrote."""
    data = tmp_path / "data" / "raw"
    monkeypatch.setattr(pull_data, "ROOT", tmp_path)
    monkeypatch.setattr(pull_data, "DATA", data)
    monkeypatch.setattr(pull_data, "MANIFEST", data / "manifest.json")
    monkeypatch.setattr(pull_data, "manifest", [])
    monkeypatch.setattr(pull_data, "COMPANIES", {"AAPL": 320193, "MSFT": 789019})
    monkeypatch.setattr(pull_data.time, "sleep", lambda _: None)
    monkeypatch.setenv("SEC_USER_AGENT", "Quality Test test@example.com")
    monkeypatch.setenv("REFRESH", "1")

    def submissions(cik):
        return {
            "filings": {
                "recent": {
                    "form": ["10-K", "10-Q", "10-K"],
                    "accessionNumber": [f"{cik:010d}-25-000001", f"{cik:010d}-25-000002", f"{cik:010d}-24-000001"],
                    "primaryDocument": ["a.htm", "q.htm", "b.htm"],
                    "filingDate": ["2025-10-31", "2025-07-31", "2024-11-01"],
                    "reportDate": ["2025-09-27", "2025-06-28", "2024-09-28"],
                }
            }
        }

    def fake_get(url, *, timeout, headers=None):
        if "/companyfacts/" in url:
            return ok(url, b'{"facts": {}}')
        if "/submissions/CIK" in url:
            cik = int(re.search(r"CIK(\d+)", url).group(1))
            return ok(url, json.dumps(submissions(cik)).encode())
        if url.endswith(".htm"):
            return ok(url, f"<html><body>10-K at {url}</body></html>".encode())
        if url.endswith("FD.zip"):
            return ok(url, index_zip([("20001", "Ann", "Lee", f"1/5/{YEAR}"), ("20002", "Bob", "Day", f"1/9/{YEAR}")]))
        return ok(url, b"Apple Inc. (AAPL) [ST] P ... Microsoft (MSFT) [ST]" if url.endswith("20002.pdf") else b"none")

    def fake_reader(stream):
        return SimpleNamespace(pages=[SimpleNamespace(extract_text=lambda: stream.getvalue().decode())])

    monkeypatch.setattr(pull_data.requests, "get", fake_get)
    monkeypatch.setattr(pull_data, "PdfReader", fake_reader)
    pull_data.main()
    return data, json.loads(pull_data.MANIFEST.read_text())


def test_manifest_snapshot_matches_its_files(pulled):
    data, manifest = pulled
    assert re.fullmatch(r"[0-9a-f]{12}", manifest["snapshot_id"])
    assert manifest["snapshot_id"] == snapshot_id(manifest["files"])
    datetime.fromisoformat(manifest["created_at"])
    paths = [f["path"] for f in manifest["files"]]
    assert len(paths) == len(set(paths))
    on_disk = {str(p.relative_to(data)) for p in data.rglob("*") if p.is_file() and p.name != "manifest.json"}
    assert on_disk == set(paths), "the folder must hold exactly what the manifest lists"


def test_every_manifest_entry_describes_its_file(pulled):
    data, manifest = pulled
    for f in manifest["files"]:
        assert not f["path"].startswith("/") and ".." not in f["path"].split("/")
        content = (data / f["path"]).read_bytes()
        assert f["bytes"] == len(content) > 0
        assert HEX64.fullmatch(f["sha256"]) and f["sha256"] == hashlib.sha256(content).hexdigest()
        assert f["source_url"].startswith("https://")
        assert f["type"] in {"xbrl", "10-K", "house-index", "ptr"}
        datetime.fromisoformat(f["pulled_at"])


def test_ten_k_entries_have_consistent_filing_metadata(pulled):
    _, manifest = pulled
    ten_ks = [f for f in manifest["files"] if f["type"] == "10-K"]
    assert {f["ticker"] for f in ten_ks} == {"AAPL", "MSFT"}
    for f in ten_ks:
        assert COMPANIES[f["ticker"]] == f["cik"]
        assert re.fullmatch(r"\d{10}-\d{2}-\d{6}", f["accession"])
        assert date.fromisoformat(f["report_date"]) < date.fromisoformat(f["filing_date"])
        assert f["path"] == f"10k/{f['ticker']}/{f['report_date']}.htm"
        assert f["accession"].replace("-", "") in f["source_url"]


def test_ptr_entries_name_our_tickers_and_a_valid_filing(pulled):
    _, manifest = pulled
    ptrs = [f for f in manifest["files"] if f["type"] == "ptr"]
    assert [f["doc_id"] for f in ptrs] == ["20002"]  # the other PTR mentions none of our tickers
    for f in ptrs:
        assert f["tickers"] and all(TICKER.match(t) and t in COMPANIES for t in f["tickers"])
        assert f["tickers"] == sorted(set(f["tickers"]))
        filed = datetime.strptime(f["filing_date"], "%m/%d/%Y").date()
        assert filed.year == YEAR  # only this year's index is pulled
        assert f["doc_id"].isdigit() and f["member"].strip() == f["member"] and f["member"]


def test_corpus_manifest_lists_each_ptr_once_with_its_hash(monkeypatch, tmp_path):
    rows = [("100", "Ann", "Lee", "1/2/2026"), ("101", "Bob", "Day", "1/3/2026"), ("102", "Sam", "Hall", "1/4/2026")]
    monkeypatch.setattr(corpus, "CORPUS", tmp_path)
    monkeypatch.setattr(corpus, "CORPUS_MANIFEST", tmp_path / "corpus_manifest.json")
    monkeypatch.setattr(corpus, "setup_logging", lambda: None)
    monkeypatch.setattr(corpus.time, "sleep", lambda _: None)
    monkeypatch.setattr(corpus, "ptr_index", lambda year: _rows(rows, year))
    monkeypatch.setattr(corpus.requests, "get", lambda url, timeout: ok(url, f"%PDF {url}".encode()))
    monkeypatch.setenv("PTR_YEARS", "2026")
    monkeypatch.setenv("MAX_PTRS", "0")
    corpus.main()

    manifest = json.loads((tmp_path / "corpus_manifest.json").read_text())
    assert manifest["snapshot_id"] == snapshot_id(manifest["files"])
    assert manifest["years"] == [2026]
    doc_ids = [f["doc_id"] for f in manifest["files"]]
    assert doc_ids == ["100", "101", "102"] and len(set(doc_ids)) == len(doc_ids)
    for f in manifest["files"]:
        assert f["path"] == f"{f['year']}/{f['doc_id']}.pdf"
        assert f["sha256"] == hashlib.sha256((tmp_path / f["path"]).read_bytes()).hexdigest()
        assert isinstance(f["scanned"], bool)
        assert f["source_url"] == corpus.PDF_URL.format(year=f["year"], doc_id=f["doc_id"])
        datetime.strptime(f["filing_date"], "%m/%d/%Y")


def _rows(rows, year):
    return [
        {"doc_id": d, "member": f"{a} {b}", "state_district": "CA01", "filing_date": filed, "year": year}
        for d, a, b, filed in rows
    ]
