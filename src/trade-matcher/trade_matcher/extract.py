"""PTR PDF -> trade rows.

pypdf turns an electronic PTR into text like this (labels like "Filing Status" come out as "F\\x00\\x00 S\\x00: New"):

    Alphabet Inc. - Class A Common
    Stock (GOOGL) [ST]
    P 07/17/202608/06/2026$1,001 - $15,000
    F  S : New
    S  O : David Taylor Trust > Schwab Joint Brokerage #1

A row is "<asset text> [<type code>] <txn type> <trade date> <notification date> <amount>". The asset text can wrap
over several lines and may start with an owner code (SP, DC, JT). We drop the label lines, join the rest, and
match rows with one regex.

Scanned PTRs (paper forms, often printed sideways) have no text layer, so they go through Tesseract OCR instead
(see ocr_rows). On the paper form the transaction type and amount are tick boxes, which OCR can't read reliably, so
OCR rows carry the asset name, owner and both dates, with txn_type/amount_range left empty rather than guessed.
That is all the ticker matcher needs. OCR rows are marked ocr=True and kept out of training (dataset.py), since
OCR noise would leak into the labels; they only get predictions.
"""

import logging
import re
import shutil
import statistics
from datetime import datetime
from pathlib import Path
from typing import Any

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
    except Exception as exc:  # noqa: BLE001 - corrupt PDFs are logged and skipped, never crash the batch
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
    for fmt in ("%m/%d/%Y", "%m/%d/%y"):  # paper forms often write 2-digit years
        try:
            return datetime.strptime(us_date, fmt).date().isoformat()
        except ValueError:
            pass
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


# ---------- OCR for scanned PTRs ----------

DATE = re.compile(r"^\d{1,2}/\d{1,2}/\d{2,4}$")
JUNK = re.compile(r"^[\W_xX]{1,3}$")  # tick marks, box edges and stray punctuation OCR picks up between columns
EDGE_JUNK = " |[]{}\\_~'`\""  # box edges OCR glues onto words: "[Invesco", "\\shares"
# OCR misreads of the owner column: "DC" comes back as "oc", "pc", "bc"; "SP" as "$P".
OWNER_OCR = {
    "DC": "DC",
    "OC": "DC",
    "PC": "DC",
    "BC": "DC",
    "0C": "DC",
    "SP": "SP",
    "$P": "SP",
    "5P": "SP",
    "JT": "JT",
    "IT": "JT",
    "J1": "JT",
}
# Words that only finish a name. A date line holding nothing else ("INC, CMN CLASS A") is the second line of a
# wrapped name, so the line above it is prepended.
SUFFIX_WORDS = {
    "inc",
    "cmn",
    "cmin",
    "class",
    "a",
    "b",
    "c",
    "corp",
    "corporation",
    "co",
    "company",
    "ltd",
    "plc",
    "llc",
    "lp",
    "ord",
    "adr",
    "shs",
    "com",
    "common",
    "stock",
    "the",
    "group",
    "holdings",
    "hldgs",
    "management",
    "fund",
    "etf",
    "tr",
    "trust",
    "n.v",
    "nv",
    "sa",
    "ag",
    "series",
    "&",
    "-",
    "new",
    "cl",
}
EXAMPLE_ROW = re.compile(r"example|mega corp|full name|ticker symbol", re.IGNORECASE)  # the form's printed sample row


def ocr_available() -> bool:
    try:
        import cv2  # noqa: F401
        import fitz  # noqa: F401
        import pytesseract  # noqa: F401
    except ImportError:
        return False
    return shutil.which("tesseract") is not None


def remove_grid(gray, line_px: int = 60):
    """The form's table borders cut through every row and garble OCR ("04/16/25" -> "fowroas"). Long horizontal and
    vertical strokes are found with a morphological opening and erased, leaving only the writing."""
    import cv2
    import numpy as np

    ink: Any = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)[1]
    horizontal: Any = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (line_px, 1)))
    vertical = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, line_px)))
    lines: Any = cv2.dilate(horizontal | vertical, np.ones((3, 3), np.uint8))
    return 255 - (ink & ~lines)


def _gray(page, dpi: int):
    import fitz
    import numpy as np

    pix = page.get_pixmap(dpi=dpi, colorspace=fitz.csGRAY)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width)


def _readable_words(data: dict) -> int:
    return sum(float(c) >= 60 and sum(ch.isalpha() for ch in str(t)) >= 3 for t, c in zip(data["text"], data["conf"]))


def upright_turns(page) -> int:
    """How many 90-degree counter-clockwise turns make the page upright. Tesseract's orientation detector is
    unreliable on these forms (confidence ~0.05), so each turn is OCR'd at low resolution and the one with the most
    confident real words wins."""
    import numpy as np
    import pytesseract
    from PIL import Image

    small = _gray(page, 100)
    scores: dict[int, int] = {}
    for k in (1, 3, 0, 2):  # sideways first: most paper PTRs are printed landscape
        img = Image.fromarray(remove_grid(np.rot90(small, k).copy(), line_px=20))
        scores[k] = _readable_words(
            pytesseract.image_to_data(img, output_type=pytesseract.Output.DICT, config="--psm 11")
        )
    return max(scores, key=lambda k: scores[k])


def ocr_words(pdf_path: Path, dpi: int = 300) -> list[list[dict]]:
    """-> per page, Tesseract's words with boxes, after turning the page upright (forms are often printed
    sideways) and erasing the table grid."""
    import fitz
    import numpy as np
    import pytesseract
    from PIL import Image

    pages = []
    for page in fitz.open(pdf_path):
        gray = np.rot90(_gray(page, dpi), upright_turns(page)).copy()
        data = pytesseract.image_to_data(
            Image.fromarray(remove_grid(gray)), output_type=pytesseract.Output.DICT, config="--psm 11"
        )
        keys = ("text", "left", "top", "width", "height", "conf")
        pages.append([dict(zip(keys, vals)) for vals in zip(*(data[k] for k in keys)) if str(vals[0]).strip()])
    return pages


def _only_suffix(tokens: list[str]) -> bool:
    return all(t.lower().strip(".,;:()") in SUFFIX_WORDS for t in tokens)


def _past_date(text: str) -> str | None:
    """ISO date, or None when OCR produced an impossible one (a trade date in the future: "2028")."""
    iso = to_iso(text)
    return iso if iso and iso <= datetime.now().date().isoformat() else None


def ocr_rows(words: list[dict], meta: dict | None = None) -> list[Trade]:
    """Tesseract words (text + box) from one upright page -> trade rows.

    A row is anchored on its dates: date words are grouped into lines by height on the page, and the asset name is
    the words on the same line to the left of the first date. Box marks and the form's sample row are dropped.
    """
    meta = meta or {}
    words = [{**w, "text": str(w["text"]).strip(EDGE_JUNK), "y": w["top"] + w["height"] / 2} for w in words]
    words = [w for w in words if w["text"] and float(w.get("conf", 100)) >= 30]
    if not words:
        return []
    line_h = statistics.median(w["height"] for w in words)
    dates = sorted((w for w in words if DATE.match(w["text"])), key=lambda w: w["y"])
    lines: list[list[dict]] = []
    for d in dates:
        if lines and abs(d["y"] - lines[-1][0]["y"]) < line_h:
            lines[-1].append(d)
        else:
            lines.append([d])
    trades = []
    for line in lines:
        line.sort(key=lambda w: w["left"])
        y, first_left = statistics.mean(w["y"] for w in line), line[0]["left"]
        left_words = sorted(
            (w for w in words if abs(w["y"] - y) < 0.8 * line_h and w["left"] + w["width"] <= first_left),
            key=lambda w: w["left"],
        )
        keep = [w for w in left_words if not JUNK.match(w["text"]) and not DATE.match(w["text"])]
        while keep and not any(c.isalpha() for c in keep[-1]["text"]):  # trailing tick marks / misread digits
            keep.pop()
        if not any(float(w.get("conf", 100)) >= 60 and sum(c.isalpha() for c in w["text"]) >= 3 for w in keep):
            continue  # nothing confidently readable: noise, not an asset name
        tokens = [w["text"] for w in keep]
        owner = None
        if tokens and tokens[0].upper() in OWNER_OCR:
            owner, tokens = OWNER_OCR[tokens[0].upper()], tokens[1:]
        if _only_suffix(tokens):  # wrapped name: take the line above too, unless it is a trade row itself
            band = [w for w in words if -1.9 * line_h < w["y"] - y < -0.6 * line_h]
            if not any(DATE.match(w["text"]) for w in band):
                above = [
                    w["text"]
                    for w in sorted(band, key=lambda w: w["left"])
                    if w["left"] + w["width"] <= first_left and not JUNK.match(w["text"])
                ]
                if above and above[0].upper() in OWNER_OCR:
                    owner, above = owner or OWNER_OCR[above[0].upper()], above[1:]
                tokens = above + tokens
        if _only_suffix(tokens):
            continue  # no company name was readable
        asset = " ".join(tokens).strip(" |[]")
        if sum(c.isalpha() for c in asset) < 3 or EXAMPLE_ROW.search(asset):
            continue
        trades.append(
            Trade(
                doc_id=str(meta.get("doc_id", "")),
                member=meta.get("member", ""),
                asset_text=asset,
                asset_type_code=None,  # paper forms have no [ST]-style codes
                txn_type=None,  # tick boxes: not read
                trade_date=_past_date(line[0]["text"]),
                notification_date=_past_date(line[1]["text"]) if len(line) > 1 else None,
                amount_range=None,  # tick boxes: not read
                owner=owner,
                filing_url=meta.get("source_url"),
                state_district=meta.get("state_district"),
                ocr=True,
            )
        )
    return trades


def extract_trades(pdf_path: Path | str, meta: dict | None = None, ocr: bool = True) -> list[Trade]:
    pdf_path = Path(pdf_path)
    text = pdf_text(pdf_path)
    if len(text.replace("\x00", "").strip()) >= 200:
        return parse_rows(text, meta)
    if not ocr or not ocr_available():
        log.info(f"{pdf_path.name}: no text layer (scanned) and OCR not available, skipped")
        return []
    try:
        trades = [t for page in ocr_words(pdf_path) for t in ocr_rows(page, meta)]
    except Exception as exc:  # noqa: BLE001  one bad scan never stops the batch
        log.warning(f"{pdf_path.name}: OCR failed: {exc}")
        return []
    log.info(f"{pdf_path.name}: scanned, {len(trades)} rows from OCR")
    return trades
