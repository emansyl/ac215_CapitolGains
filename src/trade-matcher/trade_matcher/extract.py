"""PTR PDF -> trade rows.

pypdf turns an electronic PTR into text like this (labels like "Filing Status" come out as "F\\x00\\x00 S\\x00: New"):

    Alphabet Inc. - Class A Common
    Stock (GOOGL) [ST]
    P 07/17/202608/06/2026$1,001 - $15,000
    F  S : New
    S  O : David Taylor Trust > Schwab Joint Brokerage #1

A row is "<asset text> [<type code>] <txn type> <trade date> <notification date> <amount>". The asset text can wrap
over several lines and may start with an owner code (SP, DC, JT). We drop the label lines, join the rest, and
match rows with one regex. Scanned PTRs have no text layer and return [] (OCR is a follow-up).
"""

import logging
import re
from datetime import datetime
from pathlib import Path

from pypdf import PdfReader

from trade_matcher.schema import Trade

log = logging.getLogger(__name__)

ROW = re.compile(
    r"(?P<asset>[^\[\]]+?)\s*\[(?P<code>[0-9A-Z]{2})\]\s*"
    r"(?P<txn>S \(partial\)|P|S|E)\s+"
    r"(?P<traded>\d\d/\d\d/\d{4})\s*(?P<notified>\d\d/\d\d/\d{4})\s*"
    r"(?P<amount>\$[\d,]+\s*-\s*\$[\d,]+|Over \$[\d,]+|Spouse/DC Over \$[\d,]+)?"
)
OWNER = re.compile(r"^(SP|DC|JT)\s+")
# Header/footer text that ends up between rows once lines are joined.
NOISE = [
    re.compile(r"ID Owner Asset Transaction Type Date Notification Date Amount Cap\. Gains > \$200\?"),
    re.compile(r"Filing ID #\d+"),
    re.compile(r"\* For the complete list of asset type abbreviations.*?\.aspx\."),
    re.compile(r"Clerk of the House of Representatives.*?20515"),
    re.compile(r"Name: .*?State/District: ?[A-Z]{2}\d{2}"),
]
CAP_GAINS_BOX = re.compile(r"^\s*(?:gfedc|gfedcb)?\s*")  # checkbox glyphs some PTRs print before the asset


def pdf_text(path: Path) -> str:
    try:
        return "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
    except Exception as exc:  # corrupt PDFs are logged and skipped, never crash the batch
        log.warning(f"could not read {path}: {exc}")
        return ""


def clean_lines(text: str) -> str:
    """Drop label lines (they contain NUL bytes in pypdf output) and join the rest with spaces."""
    kept = [line for line in text.splitlines() if "\x00" not in line]
    joined = " ".join(" ".join(kept).split())
    for pattern in NOISE:
        joined = pattern.sub(" ", joined)
    return " ".join(joined.split())


def normalize_amount(amount: str | None) -> str | None:
    """ "$15,001 -\n$50,000" -> "$15,001 - $50,000"; "Over $1,000,000" stays as is."""
    if not amount:
        return None
    if "-" in amount:
        low, high = (part.strip() for part in amount.split("-", 1))
        return f"{low} - {high}"
    return " ".join(amount.split())


def to_iso(us_date: str) -> str | None:
    try:
        return datetime.strptime(us_date, "%m/%d/%Y").date().isoformat()
    except ValueError:
        return None


def parse_rows(text: str, meta: dict | None = None) -> list[Trade]:
    meta = meta or {}
    trades = []
    for m in ROW.finditer(clean_lines(text)):
        asset = CAP_GAINS_BOX.sub("", m["asset"]).strip(" -")
        # Rows run together after joining; the previous row's trailing text (e.g. a capital-gains "Yes") can
        # stick to the front. Keep only what follows the last amount-like or checkbox token.
        asset = re.split(r"\$[\d,]+\s*", asset)[-1].strip()
        # Free-text "Description" lines have no NUL label, so they can run into the next asset. An owner code
        # (" SP Amgen Inc...") or, failing that, the last sentence break marks where the asset really starts.
        if len(asset) > 120:
            if parts := re.split(r"\s(?=(?:SP|DC|JT)\s+[A-Z])", asset):
                asset = parts[-1]
            if len(asset) > 120:
                asset = re.split(r"[.!?]\s+(?=[A-Z])", asset)[-1]
        owner = None
        if om := OWNER.match(asset):
            owner, asset = om[1], asset[om.end() :]
        if not asset:
            continue
        trades.append(
            Trade(
                doc_id=str(meta.get("doc_id", "")),
                member=meta.get("member", ""),
                asset_text=asset,
                asset_type_code=m["code"],
                txn_type=m["txn"],
                trade_date=to_iso(m["traded"]),
                notification_date=to_iso(m["notified"]),
                amount_range=normalize_amount(m["amount"]),
                owner=owner,
                filing_url=meta.get("source_url"),
                state_district=meta.get("state_district"),
            )
        )
    return trades


def extract_trades(pdf_path: Path | str, meta: dict | None = None) -> list[Trade]:
    pdf_path = Path(pdf_path)
    text = pdf_text(pdf_path)
    if len(text.replace("\x00", "").strip()) < 200:
        log.info(f"{pdf_path.name}: no text layer (scanned), skipped")
        return []
    return parse_rows(text, meta)
