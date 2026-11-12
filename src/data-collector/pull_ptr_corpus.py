"""MS3: pull every House trade report (PTR) for the given years, for the trade-matcher model's training data.

The MS2 pull (pull_data.py) keeps only the 100 newest PTRs that mention our 5 tickers. The trade-matcher needs
all of them: each row of a PTR names an asset ("Apple Inc. - Common Stock (AAPL) [ST]"), and the model learns to
map that text to a ticker. Output goes to data/raw/house/ptr-corpus/<year>/<DocID>.pdf plus corpus_manifest.json
(same snapshot-ID idea as manifest.json), so the training run can log exactly which data version it used.

    PTR_YEARS=2025,2026 MAX_PTRS=0 python pull_ptr_corpus.py     # MAX_PTRS=0 means no limit

Reruns only download PDFs that aren't on disk yet. Scanned (paper) PTRs have no text layer; they are kept and
marked scanned=True so the extractor can count them (OCR is a follow-up).
"""

import io
import json
import logging
import os
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, datetime
from pathlib import Path

import requests
from pypdf import PdfReader

from pull_data import DATA, setup_logging, sha256, snapshot_id

# CORPUS_DIR lets the Vertex pipeline write straight into the bucket through its /gcs/<bucket> mount.
CORPUS = Path(os.environ.get("CORPUS_DIR") or DATA / "house" / "ptr-corpus")
CORPUS_MANIFEST = CORPUS / "corpus_manifest.json"
INDEX_URL = "https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip"
PDF_URL = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{year}/{doc_id}.pdf"

log = logging.getLogger("data-collector")


def ptr_index(year):
    """<Member> rows of the year's index whose FilingType is P (periodic transaction report)."""
    resp = requests.get(INDEX_URL.format(year=year), timeout=60)
    resp.raise_for_status()
    xml = zipfile.ZipFile(io.BytesIO(resp.content)).read(f"{year}FD.xml")
    return [
        {
            "doc_id": m.findtext("DocID"),
            "member": f"{m.findtext('First')} {m.findtext('Last')}".strip(),
            "state_district": m.findtext("StateDst"),
            "filing_date": m.findtext("FilingDate"),
            "year": year,
        }
        for m in ET.fromstring(xml).iter("Member")
        if m.findtext("FilingType") == "P"
    ]


def has_text(pdf_bytes):
    """Electronic PTRs have a text layer; scanned ones return (almost) nothing."""
    try:
        text = "".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf_bytes)).pages)
    except Exception:  # noqa: BLE001 - a corrupt PDF counts as scanned; the extractor will skip it
        return False
    return len(text.replace("\x00", "").strip()) > 200


def pull_corpus(years, max_ptrs=0, delay=0.2):
    entries = []
    for year in years:
        rows = ptr_index(year)
        log.info(f"{year}: {len(rows)} PTRs in the index")
        if max_ptrs:
            rows = rows[:max_ptrs]
        for row in rows:
            path = CORPUS / str(year) / f"{row['doc_id']}.pdf"
            if path.exists():
                pdf = path.read_bytes()
            else:
                time.sleep(delay)  # be polite to the Clerk's server
                url = PDF_URL.format(year=year, doc_id=row["doc_id"])
                resp = requests.get(url, timeout=60)
                if resp.status_code != 200:
                    log.warning(f"skip {row['doc_id']}: HTTP {resp.status_code}")
                    continue
                pdf = resp.content
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(pdf)
            entries.append(
                {
                    **row,
                    "path": str(path.relative_to(CORPUS)),
                    "sha256": sha256(pdf),
                    "scanned": not has_text(pdf),
                    "source_url": PDF_URL.format(year=year, doc_id=row["doc_id"]),
                }
            )
            if len(entries) % 100 == 0:
                log.info(f"{len(entries)} PTRs saved")
    return entries


def main():
    setup_logging()
    years = [int(y) for y in os.environ.get("PTR_YEARS", f"{date.today().year - 1},{date.today().year}").split(",")]
    entries = pull_corpus(years, max_ptrs=int(os.environ.get("MAX_PTRS", "0")))
    snapshot = snapshot_id(entries)
    CORPUS.mkdir(parents=True, exist_ok=True)
    manifest = json.dumps(
        {
            "snapshot_id": snapshot,
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "years": years,
            "files": entries,
        },
        indent=2,
    )
    # corpus_manifest.json is the current snapshot. A copy per snapshot ID is kept too, so an older snapshot's exact
    # file list (and sha256 of each PDF) is preserved, not just identified. PDFs are never deleted, so every file an
    # old manifest lists is still in the corpus folder.
    CORPUS_MANIFEST.write_text(manifest)
    (CORPUS / "manifests").mkdir(exist_ok=True)
    (CORPUS / "manifests" / f"{snapshot}.json").write_text(manifest)
    scanned = sum(e["scanned"] for e in entries)
    log.info(f"done: {len(entries)} PTRs ({scanned} scanned), corpus snapshot {snapshot} -> {CORPUS_MANIFEST}")


if __name__ == "__main__":
    main()
