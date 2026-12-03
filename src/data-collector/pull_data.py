"""Pull data for 5 example stocks from SEC XBRL, EDGAR 10-Ks, and House PTRs into data/raw/.

Every saved file is recorded in data/raw/manifest.json (source URL, filing metadata, SHA-256), and the
manifest gets a snapshot ID: a short hash of all file hashes. Same files -> same ID, so the other
containers log and store this ID to show which version of the data they used.
"""

import hashlib
import io
import json
import logging
import os
import re
import shutil
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, datetime
from pathlib import Path

import requests
from pypdf import PdfReader

# SEC identifies companies by CIK (Central Index Key) rather than ticker; these are the CIKs for our 5 stocks.
# The full ticker -> CIK list can be downloaded from https://www.sec.gov/files/company_tickers.json.
COMPANIES = {"AAPL": 320193, "MSFT": 789019, "NVDA": 1045810, "AMZN": 1018724, "JPM": 19617}
TEN_KS_PER_COMPANY = 5
PTRS_TO_SCAN = 100

# Repo root locally (src/data-collector/ -> ../..); the Dockerfile sets APP_ROOT=/app.
ROOT = Path(os.environ.get("APP_ROOT") or Path(__file__).resolve().parents[2])
DATA = ROOT / "data" / "raw"
MANIFEST = DATA / "manifest.json"
TICKER_PATTERN = re.compile(r"\((" + "|".join(COMPANIES) + r")\)")  # PTRs write tickers like "(AAPL)"

log = logging.getLogger("data-collector")
manifest: list[dict] = []  # one dict per saved file, written to MANIFEST at the end


def setup_logging():
    """Each download is one log line, printed and appended to logs/data-collector.log."""
    (ROOT / "logs").mkdir(exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s data-collector %(message)s",
        handlers=[logging.StreamHandler(), logging.FileHandler(ROOT / "logs" / "data-collector.log")],
    )


def sha256(content):
    return hashlib.sha256(content if isinstance(content, bytes) else content.encode()).hexdigest()


def snapshot_id(entries):
    """Short hash of every file's path + hash. Doesn't depend on download order or time."""
    return sha256("\n".join(sorted(f"{e['path']} {e['sha256']}" for e in entries)))[:12]


def find_tickers(text):
    return sorted(set(TICKER_PATTERN.findall(text)))


def latest_10ks(filings, n=TEN_KS_PER_COMPANY):
    """The n most recent original 10-Ks (amendments like 10-K/A are skipped). EDGAR lists newest first."""
    return [f for f in filings if f["form"] == "10-K"][:n]


DEFAULT_USER_AGENT = "CapitolGains research capitolgains@example.com"  # same default as trade_matcher/rules.py


def sec_get(url, attempts=3):
    # SEC asks for a name + contact email on every request; .env can override the project default.
    headers = {"User-Agent": os.environ.get("SEC_USER_AGENT") or DEFAULT_USER_AGENT}
    for attempt in range(attempts):
        time.sleep(0.15 if attempt == 0 else 5)  # SEC allows at most 10 requests per second; wait longer on retries
        try:
            resp = requests.get(url, headers=headers, timeout=60)
            resp.raise_for_status()
            return resp
        except requests.RequestException as err:  # occasional dropped connections shouldn't stop the whole pull
            log.info(f"retrying {url} after error: {err}")
    raise RuntimeError(f"giving up on {url} after {attempts} attempts")


def save(path, content, **meta):
    """Write the file and add it to the manifest with its hash and whatever metadata the caller passes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    data = content if isinstance(content, bytes) else content.encode()
    path.write_bytes(data)
    manifest.append(
        {
            "path": str(path.relative_to(DATA)),
            **meta,
            "bytes": len(data),
            "sha256": sha256(data),
            "pulled_at": datetime.now().isoformat(timespec="seconds"),
        }
    )


def pull_xbrl_facts():
    """Every number each company has reported in XBRL, as one JSON file per company."""
    for ticker, cik in COMPANIES.items():
        url = f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
        save(DATA / "xbrl" / f"{ticker}.json", sec_get(url).text, type="xbrl", ticker=ticker, cik=cik, source_url=url)
        log.info(f"saved xbrl facts {ticker}")


# sec.gov appends a bot-check <script> with a random path to every HTML page it serves, so the same 10-K
# downloaded on two days would get two hashes (and a new snapshot ID). It's not part of the filing: drop it.
SEC_INJECTED_SCRIPT = re.compile(r'<script type="text/javascript"\s+src="/[A-Za-z0-9/_\-]+"></script>(?=</body>)')


def clean_sec_html(html):
    return SEC_INJECTED_SCRIPT.sub("", html)


def pull_10ks():
    """The most recent 10-K filings (main HTML document) for each company."""
    for ticker, cik in COMPANIES.items():
        sub = sec_get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json").json()
        # The first page holds only ~1,000 recent filings; frequent filers like JPM need the older pages too.
        pages = [sub["filings"]["recent"]]
        for extra in sub["filings"].get("files", []):
            pages.append(sec_get(f"https://data.sec.gov/submissions/{extra['name']}").json())

        filings = [dict(zip(page.keys(), row)) for page in pages for row in zip(*page.values())]
        for f in latest_10ks(filings):
            accession = f["accessionNumber"].replace("-", "")
            url = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{f['primaryDocument']}"
            save(
                DATA / "10k" / ticker / f"{f['reportDate']}.htm",
                clean_sec_html(sec_get(url).text),
                type="10-K",
                ticker=ticker,
                cik=cik,
                accession=f["accessionNumber"],
                filing_date=f["filingDate"],
                report_date=f["reportDate"],
                source_url=url,
            )
            log.info(f"saved 10-K {ticker} FY ending {f['reportDate']} from {url}")


def filing_datetime(member):
    """A <Member> row's FilingDate; a row without one sorts as oldest instead of crashing the whole pull."""
    text = member.findtext("FilingDate")
    return datetime.strptime(text, "%m/%d/%Y") if text else datetime.min


def pull_house_ptrs():
    """The newest House trade reports (PTRs) that mention one of our tickers, e.g. "(AAPL)"."""
    # Simplified: only this year's index is pulled, and there is no summary file or count of skipped PDFs.
    # Scanned (paper) PTRs have no text layer, so they are silently skipped until we add OCR.
    year = date.today().year
    index_url = f"https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip"
    index_zip = requests.get(index_url, timeout=60)
    index_zip.raise_for_status()
    index_xml = zipfile.ZipFile(io.BytesIO(index_zip.content)).read(f"{year}FD.xml")
    save(DATA / "house" / f"{year}FD.xml", index_xml, type="house-index", year=year, source_url=index_url)

    # Each <Member> row is one filing; FilingType "P" is a periodic transaction report. Sort newest first.
    ptrs = [m for m in ET.fromstring(index_xml).iter("Member") if m.findtext("FilingType") == "P"]
    ptrs.sort(key=filing_datetime, reverse=True)

    for m in ptrs[:PTRS_TO_SCAN]:
        doc_id = m.findtext("DocID")
        time.sleep(0.25)  # be polite to the Clerk's server
        url = f"https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{year}/{doc_id}.pdf"
        pdf = requests.get(url, timeout=60).content
        text = "".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf)).pages)
        tickers = find_tickers(text)
        if tickers:
            member = f"{m.findtext('First')} {m.findtext('Last')}"
            save(
                DATA / "house" / "ptr-pdfs" / str(year) / f"{doc_id}.pdf",
                pdf,
                type="ptr",
                tickers=tickers,
                doc_id=doc_id,
                member=member,
                state_district=m.findtext("StateDst"),
                filing_date=m.findtext("FilingDate"),
                source_url=url,
            )
            log.info(f"saved PTR {doc_id} {member} ({m.findtext('FilingDate')}): {', '.join(tickers)}")


def main():
    setup_logging()
    # Skip the ~2 min download if a finished pull is already here; REFRESH=1 forces a fresh pull.
    if MANIFEST.exists() and os.environ.get("REFRESH") != "1":
        snapshot = json.loads(MANIFEST.read_text())["snapshot_id"]
        log.info(f"skipping pull: {DATA} already has data snapshot {snapshot} (set REFRESH=1 to re-download)")
        return
    shutil.rmtree(DATA, ignore_errors=True)  # start clean so the folder holds exactly what the manifest lists
    pull_xbrl_facts()
    pull_10ks()
    pull_house_ptrs()
    # Written last, so a pull that crashes halfway leaves no manifest and the next run starts over.
    snapshot = snapshot_id(manifest)
    MANIFEST.write_text(
        json.dumps(
            {"snapshot_id": snapshot, "created_at": datetime.now().isoformat(timespec="seconds"), "files": manifest},
            indent=2,
        )
    )
    log.info(f"done: {len(manifest)} files, data snapshot {snapshot} written to {MANIFEST.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
