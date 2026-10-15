"""Pull data for 5 example stocks from SEC XBRL, EDGAR 10-Ks, and House PTRs into data/raw/."""

import io
import logging
import os
import re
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

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "raw"
SEC_HEADERS = {"User-Agent": os.environ["SEC_USER_AGENT"]}  # SEC requires a name + contact email

# Each download is one log line, printed and appended to logs/data-pull.log.
(ROOT / "logs").mkdir(exist_ok=True)
logging.basicConfig(level=logging.INFO, format="%(asctime)s data-pull %(message)s",
                    handlers=[logging.StreamHandler(), logging.FileHandler(ROOT / "logs" / "data-pull.log")])
log = logging.getLogger("data-pull")


def sec_get(url, attempts=3):
    for attempt in range(attempts):
        time.sleep(0.15 if attempt == 0 else 5)  # SEC allows at most 10 requests per second; wait longer on retries
        try:
            resp = requests.get(url, headers=SEC_HEADERS, timeout=60)
            resp.raise_for_status()
            return resp
        except requests.RequestException as err:  # occasional dropped connections shouldn't stop the whole pull
            log.info(f"retrying {url} after error: {err}")
    raise RuntimeError(f"giving up on {url} after {attempts} attempts")


def save(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        path.write_bytes(content)
    else:
        path.write_text(content)


def pull_xbrl_facts():
    """Every number each company has reported in XBRL, as one JSON file per company."""
    for ticker, cik in COMPANIES.items():
        facts = sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json").text
        save(DATA / "xbrl" / f"{ticker}.json", facts)
        log.info(f"saved xbrl facts {ticker}")


def pull_10ks():
    """The most recent 10-K filings (main HTML document) for each company."""
    for ticker, cik in COMPANIES.items():
        sub = sec_get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json").json()
        # The first page holds only ~1,000 recent filings; frequent filers like JPM need the older pages too.
        pages = [sub["filings"]["recent"]]
        for extra in sub["filings"].get("files", []):
            pages.append(sec_get(f"https://data.sec.gov/submissions/{extra['name']}").json())

        filings = [
            dict(zip(page.keys(), row)) for page in pages for row in zip(*page.values())
        ]
        ten_ks = [f for f in filings if f["form"] == "10-K"][:TEN_KS_PER_COMPANY]
        for f in ten_ks:
            accession = f["accessionNumber"].replace("-", "")
            url = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{f['primaryDocument']}"
            save(DATA / "10k" / ticker / f"{f['reportDate']}.htm", sec_get(url).text)
            log.info(f"saved 10-K {ticker} FY ending {f['reportDate']} from {url}")


def pull_house_ptrs():
    """The newest House trade reports (PTRs) that mention one of our tickers, e.g. "(AAPL)"."""
    # Simplified: only this year's index is pulled, and there is no summary file or count of skipped PDFs.
    # Scanned (paper) PTRs have no text layer, so they are silently skipped until we add OCR.
    year = date.today().year
    index_zip = requests.get(f"https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip", timeout=60)
    index_zip.raise_for_status()
    index_xml = zipfile.ZipFile(io.BytesIO(index_zip.content)).read(f"{year}FD.xml")
    save(DATA / "house" / f"{year}FD.xml", index_xml)

    # Each <Member> row is one filing; FilingType "P" is a periodic transaction report. Sort newest first.
    ptrs = [m for m in ET.fromstring(index_xml).iter("Member") if m.findtext("FilingType") == "P"]
    ptrs.sort(key=lambda m: datetime.strptime(m.findtext("FilingDate"), "%m/%d/%Y"), reverse=True)

    ticker_pattern = re.compile(r"\((" + "|".join(COMPANIES) + r")\)")
    for m in ptrs[:PTRS_TO_SCAN]:
        doc_id = m.findtext("DocID")
        time.sleep(0.25)  # be polite to the Clerk's server
        pdf = requests.get(f"https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{year}/{doc_id}.pdf", timeout=60).content
        text = "".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf)).pages)
        tickers = sorted(set(ticker_pattern.findall(text)))
        if tickers:
            save(DATA / "house" / "ptr-pdfs" / str(year) / f"{doc_id}.pdf", pdf)
            log.info(f"saved PTR {doc_id} {m.findtext('First')} {m.findtext('Last')} ({m.findtext('FilingDate')}): {', '.join(tickers)}")


if __name__ == "__main__":
    # Skip the ~2 min download if data is already here; REFRESH=1 forces a fresh pull.
    if any(DATA.glob("*/*")) and os.environ.get("REFRESH") != "1":
        log.info(f"skipping pull: {DATA} already has data (set REFRESH=1 to re-download)")
    else:
        pull_xbrl_facts()
        pull_10ks()
        pull_house_ptrs()
