"""Run with: uv run pytest (from src/data-collector). No network needed."""

import hashlib
import io
import json
import runpy
import zipfile
from datetime import date
from types import SimpleNamespace

import pytest
import requests

import pull_data
from pull_data import clean_sec_html, find_tickers, latest_10ks, snapshot_id


@pytest.mark.unit
def test_find_tickers_only_matches_our_tickers_in_parentheses():
    text = "SP Apple Inc. - Common Stock (AAPL) [ST] ... Microsoft Corporation (MSFT) ... Tesla (TSLA) ... AAPL"
    assert find_tickers(text) == ["AAPL", "MSFT"]


@pytest.mark.unit
def test_find_tickers_dedupes():
    assert find_tickers("(NVDA) bought, (NVDA) sold") == ["NVDA"]


@pytest.mark.unit
def test_latest_10ks_skips_amendments_and_keeps_order():
    filings = [
        {"form": "10-Q"},
        {"form": "10-K", "id": 1},
        {"form": "10-K/A"},
        {"form": "10-K", "id": 2},
        {"form": "10-K", "id": 3},
    ]
    assert [f["id"] for f in latest_10ks(filings, n=2)] == [1, 2]


@pytest.mark.unit
def test_snapshot_id_is_stable_and_order_independent():
    a = [{"path": "xbrl/AAPL.json", "sha256": "aa"}, {"path": "10k/AAPL/2025.htm", "sha256": "bb"}]
    assert snapshot_id(a) == snapshot_id(list(reversed(a)))
    assert len(snapshot_id(a)) == 12


@pytest.mark.unit
def test_snapshot_id_changes_when_any_file_changes():
    a = [{"path": "xbrl/AAPL.json", "sha256": "aa"}]
    b = [{"path": "xbrl/AAPL.json", "sha256": "ab"}]
    assert snapshot_id(a) != snapshot_id(b)


@pytest.mark.unit
def test_clean_sec_html_drops_the_rotating_bot_check_script():
    # Two downloads of the same 10-K on different days: only the injected script path differs.
    day1 = '<div>Apple Inc. | 2025 Form 10-K | 58</div><script type="text/javascript"  src="/0aVhYt/d/M/o3xv"></script></body></html>'
    day2 = '<div>Apple Inc. | 2025 Form 10-K | 58</div><script type="text/javascript"  src="/ZKIQkH/5jIN4S/q-x_1"></script></body></html>'
    assert clean_sec_html(day1) == clean_sec_html(day2) == "<div>Apple Inc. | 2025 Form 10-K | 58</div></body></html>"


def response(url, content, status=200):
    response = requests.Response()
    response.url = url
    response.status_code = status
    response._content = content
    return response


@pytest.mark.unit
@pytest.mark.parametrize("final_status", [200, 503])
def test_sec_get_retries_connection_and_http_errors(monkeypatch, final_status):
    url = "https://data.sec.gov/example"
    expected = response(url, b"test facts", final_status)
    outcomes = iter([requests.ConnectionError("connection dropped"), response(url, b"", 429), expected])
    delays = []

    def fake_get(request_url, *, headers, timeout):
        assert request_url == url
        assert headers["User-Agent"] == "Collector Test test@example.com"
        outcome = next(outcomes)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setenv("SEC_USER_AGENT", "Collector Test test@example.com")
    monkeypatch.setattr(pull_data.requests, "get", fake_get)
    monkeypatch.setattr(pull_data.time, "sleep", delays.append)

    if final_status == 200:
        assert pull_data.sec_get(url) is expected
    else:
        with pytest.raises(RuntimeError, match="after 3 attempts"):
            pull_data.sec_get(url)
    assert delays == [0.15, 5, 5]


@pytest.fixture
def raw_data(monkeypatch, tmp_path):
    data = tmp_path / "data" / "raw"
    monkeypatch.setattr(pull_data, "ROOT", tmp_path)
    monkeypatch.setattr(pull_data, "DATA", data)
    monkeypatch.setattr(pull_data, "MANIFEST", data / "manifest.json")
    monkeypatch.setattr(pull_data, "manifest", [])
    monkeypatch.setenv("APP_ROOT", str(tmp_path))
    monkeypatch.setenv("SEC_USER_AGENT", "Collector Test test@example.com")
    monkeypatch.delenv("REFRESH", raising=False)
    monkeypatch.setattr(pull_data.time, "sleep", lambda _: None)
    return data


@pytest.mark.integration
def test_main_refreshes_downloads_and_documents_the_snapshot(monkeypatch, raw_data):
    year = date.today().year
    sec = "https://data.sec.gov"
    archive = "https://www.sec.gov/Archives/edgar/data/320193"
    house = "https://disclosures-clerk.house.gov/public_disc"
    xbrl_url = f"{sec}/api/xbrl/companyfacts/CIK0000320193.json"
    recent_url = f"{archive}/000032019325000001/new.htm"
    older_url = f"{archive}/000032019324000001/old.htm"
    index_xml = f"""<FinancialDisclosure>
    <Member><FilingType>P</FilingType><FilingDate>1/2/{year}</FilingDate><DocID>100</DocID></Member>
    <Member><FilingType>O</FilingType><FilingDate>1/4/{year}</FilingDate><DocID>101</DocID></Member>
    <Member><FilingType>P</FilingType><FilingDate>1/3/{year}</FilingDate><DocID>102</DocID></Member>
    <Member><First>Ann</First><Last>Lee</Last><FilingType>P</FilingType><FilingDate>1/5/{year}</FilingDate>
    <DocID>103</DocID><StateDst>CA01</StateDst></Member>
    </FinancialDisclosure>""".encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as index_zip:
        index_zip.writestr(f"{year}FD.xml", index_xml)

    recent = {
        "form": ["10-K/A", "10-K"],
        "accessionNumber": ["0000320193-25-000002", "0000320193-25-000001"],
        "primaryDocument": ["amendment.htm", "new.htm"],
        "filingDate": ["2025-11-05", "2025-11-01"],
        "reportDate": ["2025-09-30", "2025-09-30"],
    }
    older = {
        "form": ["10-K"],
        "accessionNumber": ["0000320193-24-000001"],
        "primaryDocument": ["old.htm"],
        "filingDate": ["2024-11-01"],
        "reportDate": ["2024-09-30"],
    }
    retained_pdf = f"{house}/ptr-pdfs/{year}/103.pdf"
    skipped_pdf = f"{house}/ptr-pdfs/{year}/102.pdf"
    payloads = {
        xbrl_url: b'{"facts": {}}',
        f"{sec}/submissions/CIK0000320193.json": json.dumps(
            {"filings": {"recent": recent, "files": [{"name": "older.json"}]}}
        ).encode(),
        f"{sec}/submissions/older.json": json.dumps(older).encode(),
        recent_url: b'<body>Recent filing<script type="text/javascript" src="/rotating-id"></script></body>',
        older_url: b"<body>Older filing</body>",
        f"{house}/financial-pdfs/{year}FD.zip": buffer.getvalue(),
        retained_pdf: b"trades in (AAPL)",
        skipped_pdf: b"trades in (TSLA)",
    }

    def fake_get(url, *, timeout, headers=None):
        return response(url, payloads[url])

    def fake_pdf_reader(stream):
        return SimpleNamespace(pages=[SimpleNamespace(extract_text=lambda: stream.getvalue().decode())])

    monkeypatch.setattr(pull_data.requests, "get", fake_get)
    monkeypatch.setattr(pull_data, "PdfReader", fake_pdf_reader)
    monkeypatch.setattr(pull_data, "COMPANIES", {"AAPL": 320193})
    monkeypatch.setattr(pull_data, "PTRS_TO_SCAN", 2)
    monkeypatch.setenv("REFRESH", "1")
    raw_data.mkdir(parents=True)
    pull_data.MANIFEST.write_text('{"snapshot_id": "old"}')
    stale_file = raw_data / "stale.txt"
    stale_file.write_text("remove on refresh")

    pull_data.main()

    manifest = json.loads(pull_data.MANIFEST.read_text())
    entries = {entry["path"]: entry for entry in manifest["files"]}
    expected_files = {
        "xbrl/AAPL.json": payloads[xbrl_url],
        "10k/AAPL/2025-09-30.htm": b"<body>Recent filing</body>",
        "10k/AAPL/2024-09-30.htm": b"<body>Older filing</body>",
        f"house/{year}FD.xml": index_xml,
        f"house/ptr-pdfs/{year}/103.pdf": payloads[retained_pdf],
    }
    assert entries.keys() == expected_files.keys()
    for path, contents in expected_files.items():
        assert (raw_data / path).read_bytes() == contents
        assert entries[path]["bytes"] == len(contents)
        assert entries[path]["sha256"] == hashlib.sha256(contents).hexdigest()
    assert entries[f"house/ptr-pdfs/{year}/103.pdf"]["tickers"] == ["AAPL"]
    assert entries["10k/AAPL/2025-09-30.htm"]["accession"] == "0000320193-25-000001"
    assert manifest["snapshot_id"] == snapshot_id(manifest["files"])
    assert not stale_file.exists()

    runpy.run_module("make_data_doc", run_name="__main__")
    documentation = (pull_data.ROOT / "docs" / "DATA.md").read_text()
    assert f"`{manifest['snapshot_id']}`" in documentation
    assert f"| yes | [10-K]({recent_url}) |" in documentation
    assert f"|  | [10-K]({older_url}) |" in documentation
    assert f"| 103 | Ann Lee | CA01 | 1/5/{year} | AAPL | [PDF]({retained_pdf}) |" in documentation

    def unexpected_download(*args, **kwargs):
        pytest.fail("finished snapshot was downloaded again")

    monkeypatch.delenv("REFRESH")
    monkeypatch.setattr(pull_data.requests, "get", unexpected_download)
    pull_data.main()
    assert json.loads(pull_data.MANIFEST.read_text()) == manifest


@pytest.mark.integration
def test_main_leaves_no_manifest_when_download_fails(monkeypatch, raw_data):
    monkeypatch.setattr(pull_data, "COMPANIES", {"AAPL": 320193})

    def fake_get(url, *, timeout, headers=None):
        if "/companyfacts/" in url:
            return response(url, b'{"facts": {}}')
        return response(url, b"", 503)

    monkeypatch.setattr(pull_data.requests, "get", fake_get)
    with pytest.raises(RuntimeError, match="/submissions/"):
        pull_data.main()
    assert (raw_data / "xbrl" / "AAPL.json").is_file()
    assert not pull_data.MANIFEST.exists()


@pytest.mark.unit
@pytest.mark.parametrize("env", [None, ""])
def test_sec_get_uses_project_user_agent_when_unset(monkeypatch, env):
    """A fresh clone needs no .env: an unset or empty SEC_USER_AGENT falls back to the project's contact string."""
    seen = {}

    def fake_get(url, headers, timeout):
        seen["agent"] = headers["User-Agent"]
        return SimpleNamespace(raise_for_status=lambda: None)

    if env is None:
        monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    else:
        monkeypatch.setenv("SEC_USER_AGENT", env)
    monkeypatch.setattr(pull_data.requests, "get", fake_get)
    monkeypatch.setattr(pull_data.time, "sleep", lambda s: None)
    pull_data.sec_get("https://www.sec.gov/x")
    assert seen["agent"] == pull_data.DEFAULT_USER_AGENT
    assert "@" in seen["agent"]
