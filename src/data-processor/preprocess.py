"""Chunk the pulled PTR PDFs and 10-K Items 1, 1A and 7, embed each chunk, and load them into pgvector.
Also computes each ticker's report numbers (report_data.py) and loads them into the reports table."""

import html
import json
import logging
import os
import re
from pathlib import Path

import psycopg
import requests
from pypdf import PdfReader

import report_data

DATA = Path(os.environ.get("DATA_DIR", "/app/data/raw"))
EMBEDDER_URL = os.environ.get("EMBEDDER_URL", "http://model-deploy:8000")
WORDS_PER_CHUNK = 80  # roughly 3-5 sentences
# Bump when chunking changes, so an existing database is rebuilt even if the data snapshot is the same.
PROCESSING_VERSION = "items-1-1a-7"
BATCH_SIZE = 64  # chunks sent to the embedder per request
# Items 1, 1A and 7 of one 10-K are ~200-370 chunks, about 15 s to embed on CPU, so the newest 10-K per company
# loads in about a minute. Older 10-Ks are pulled and listed in docs/DATA.md; raise this to embed them too.
TEN_KS_PER_COMPANY = 1

log = logging.getLogger("data-processor")


def setup_logging():
    """Each step is one log line, printed and appended to logs/data-processor.log."""
    Path("logs").mkdir(exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s data-processor %(message)s",
        handlers=[logging.StreamHandler(), logging.FileHandler("logs/data-processor.log")],
    )


def pdf_text(path):
    return " ".join(page.extract_text() or "" for page in PdfReader(path).pages)


def html_text(path):
    raw = path.read_text(errors="ignore")
    raw = re.sub(r"(?is)<(script|style|ix:header).*?</\1>", " ", raw)  # drop code and hidden XBRL data
    return html.unescape(re.sub(r"(?s)<[^>]+>", " ", raw))  # drop the remaining tags


def read_manifest():
    """The data collector's manifest: snapshot ID plus metadata (source URL etc.) for each file, keyed by path."""
    manifest = json.loads((DATA / "manifest.json").read_text())
    return manifest["snapshot_id"], {f["path"]: f for f in manifest["files"]}


def newest(paths, n):
    """10-Ks are named by fiscal-year-end date (YYYY-MM-DD.htm), so sorting by name puts the newest last."""
    return sorted(paths)[-n:]


# 10-K item headings in filing order, with the start of each title (compared with spaces removed, because
# some filings split words across tags, e.g. Microsoft's "ITEM 1. B USINESS").
ITEM_TITLES = [
    ("1", "business"),
    ("1A", "riskfactors"),
    ("1B", "unresolved"),
    ("1C", "cybersecurity"),
    ("2", "properties"),
    ("3", "legalproceedings"),
    ("4", "minesafety"),
    ("5", "market"),
    ("6", "reserved"),
    ("7", "management"),
    ("7A", "quantitative"),
    ("8", "financialstatements"),
    ("9", "changes"),
    ("9A", "controls"),
    ("9B", "otherinformation"),
    ("9C", "disclosure"),
    ("10", "directors"),
]
ITEM_ORDER = {item: i for i, (item, _) in enumerate(ITEM_TITLES)}
ITEMS_TO_EMBED = ["1", "1A", "7"]  # business overview, risk factors, management's discussion (the MS1 plan)
MIN_SECTION_WORDS = 200
# Words that mark a mention of an item rather than its heading: "see Item 1A: Risk Factors on pages 9-31".
CROSS_REFERENCE = re.compile(r"(?i)\bon pages?\b|\b(?:in|of) (?:this|our|the)\b|\bfor (?:a|additional|further)\b|[”\"]")
HEADING = re.compile(r"(?i)\bitem\s*(1[abc]?|[2-6]|7a?|8|9[abc]?|10)\s*[.:]")


def heading_items(text):
    """(position, item) for every real item heading. Mentions like "Item 1A of this Form" don't count:
    the heading has to be followed by the item's title, and not by cross-reference words."""
    found = []
    for m in HEADING.finditer(text):
        item = m.group(1).upper()
        title = re.sub(r"[^a-z]", "", text[m.end() : m.end() + 60].lower())
        if title.startswith(dict(ITEM_TITLES)[item]) and not CROSS_REFERENCE.search(text[m.end() : m.end() + 50]):
            found.append((m.start(), item))
    return found


def sections(text):
    """Split a 10-K into {item: text} for ITEMS_TO_EMBED.
    An item runs from its heading to the next heading of a *later* item. Headings that share the same end
    (a quoted "Item 1A. Risk Factors" just before the real one) collapse to the last one, the table of contents
    loses because each entry is one short line, and a mention with no later heading after it is ignored.
    Some filers (JPMorgan) put only a pointer under Item 7, so items under MIN_SECTION_WORDS are dropped."""
    headings = heading_items(text)
    spans = {}
    for i, (start, item) in enumerate(headings):
        if item not in ITEMS_TO_EMBED:
            continue
        end = next((pos for pos, later in headings[i + 1 :] if ITEM_ORDER[later] > ITEM_ORDER[item]), None)
        if end is not None:
            spans[(item, end)] = start  # later headings with the same end overwrite earlier ones
    best: dict[str, str] = {}
    for (item, end), start in spans.items():
        if end - start > len(best.get(item, "")):
            best[item] = text[start:end]
    return {
        item: best[item] for item in ITEMS_TO_EMBED if item in best and len(best[item].split()) >= MIN_SECTION_WORDS
    }


def chunk(text):
    words = text.replace("\x00", " ").split()  # some PDFs contain NUL characters, which Postgres rejects
    return [" ".join(words[i : i + WORDS_PER_CHUNK]) for i in range(0, len(words), WORDS_PER_CHUNK)]


def documents():
    """Yield (doc_type, ticker, source path, section, text) for every pulled document.
    10-Ks are cut down to Items 1, 1A and 7: the cover page, table of contents and exhibits crowd out
    useful passages in search (see docs/RAG_EXAMPLE.md)."""
    for path in sorted(DATA.glob("house/ptr-pdfs/*/*.pdf")):
        yield "ptr", None, path, None, pdf_text(path)
    for company in sorted(DATA.glob("10k/*")):
        for path in newest(company.glob("*.htm"), TEN_KS_PER_COMPANY):
            found = sections(html_text(path))
            log.info(f"{path.relative_to(DATA)}: items {', '.join(found) or 'none found'}")
            for item, text in found.items():
                yield "10-K", company.name, path, f"Item {item}", text


def load_reports(conn, snapshot, files):
    """Rebuild the reports table: one row per ticker with its numbers, flags and trades, plus the same facts
    and trades as short text for the LLM prompt. Cheap (no embedding), so it runs on every start."""
    tickers = sorted(p.stem for p in DATA.glob("xbrl/*.json"))
    ptrs = [(pdf_text(DATA / path), meta) for path, meta in files.items() if meta.get("type") == "ptr"]
    trades = report_data.build_trades(ptrs, set(tickers))
    conn.execute("DROP TABLE IF EXISTS reports")
    conn.execute(
        "CREATE TABLE reports (ticker TEXT PRIMARY KEY, company TEXT, report JSONB, facts TEXT, trades TEXT, "
        "data_version TEXT)"
    )
    for ticker in tickers:
        xbrl = json.loads((DATA / "xbrl" / f"{ticker}.json").read_text())
        ten_ks = newest(DATA.glob(f"10k/{ticker}/*.htm"), 1)
        ten_k_url = files.get(str(ten_ks[0].relative_to(DATA)), {}).get("source_url") if ten_ks else None
        report = report_data.build_report(
            ticker, xbrl, files.get(f"xbrl/{ticker}.json", {}).get("source_url"), trades, ten_k_url
        )
        problems = report_data.report_problems(report)
        if problems:
            log.warning(f"skipping report {ticker}: {'; '.join(problems)}")
            continue
        conn.execute(
            "INSERT INTO reports VALUES (%s, %s, %s, %s, %s, %s)",
            (
                ticker,
                report["company"],
                json.dumps(report),
                report_data.facts_text(report),
                report_data.trades_text(report),
                snapshot,
            ),
        )
        log.info(
            f"report {ticker}: {len(report['kpis'])} KPIs, {len(report['flags'])} flags, {len(report['trades'])} trades"
        )


def auth_headers():
    """On Cloud Run the embedder is private: send a Google identity token for this job's service account.
    Locally (USE_GCP_AUTH unset) no token is needed."""
    if os.environ.get("USE_GCP_AUTH") != "1":
        return {}
    token = requests.get(
        "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity",
        params={"audience": EMBEDDER_URL},
        headers={"Metadata-Flavor": "Google"},
        timeout=10,
    ).text
    return {"Authorization": f"Bearer {token}"}


def embed(texts):
    resp = requests.post(f"{EMBEDDER_URL}/embed", json={"texts": texts}, headers=auth_headers(), timeout=300)
    resp.raise_for_status()
    return resp.json()["vectors"]


def main():
    setup_logging()
    snapshot, files = read_manifest()
    log.info(f"using data snapshot {snapshot} ({len(files)} files in manifest)")

    # The whole load is one transaction: if it fails partway, the previous table is kept untouched.
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        load_reports(conn, snapshot, files)

        # Skip the embedding if this snapshot is already loaded with the current chunking;
        # a new snapshot, a new PROCESSING_VERSION or REFRESH=1 rebuilds.
        if os.environ.get("REFRESH") != "1" and (conn.execute("SELECT to_regclass('chunks')").fetchone() or [None])[0]:
            has_version = conn.execute(
                "SELECT 1 FROM information_schema.columns WHERE table_name = 'chunks' "
                "AND column_name = 'processing_version'"
            ).fetchone()
            loaded = (
                conn.execute("SELECT data_version, processing_version, count(*) FROM chunks GROUP BY 1, 2").fetchall()
                if has_version
                else [("old", "old", 0)]
            )
            if len(loaded) == 1 and loaded[0][:2] == (snapshot, PROCESSING_VERSION):
                log.info(
                    f"skipping, {loaded[0][2]} chunks from snapshot {snapshot} already loaded (set REFRESH=1 to rebuild)"
                )
                return
            log.info(f"database has {loaded or 'no chunks'}, rebuilding for snapshot {snapshot} ({PROCESSING_VERSION})")

        conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
        conn.execute("DROP TABLE IF EXISTS chunks")
        conn.execute("""CREATE TABLE chunks (
            id SERIAL PRIMARY KEY, doc_type TEXT, ticker TEXT, source TEXT, source_url TEXT, section TEXT,
            chunk_index INT, content TEXT, data_version TEXT, processing_version TEXT, embedding VECTOR(384))""")
        log.info("created table chunks")

        total = 0
        for doc_type, ticker, path, section, text in documents():
            pieces = chunk(text)
            source = str(path.relative_to(DATA))
            source_url = files.get(source, {}).get("source_url")
            for start in range(0, len(pieces), BATCH_SIZE):
                batch = pieces[start : start + BATCH_SIZE]
                rows = [
                    (
                        doc_type,
                        ticker,
                        source,
                        source_url,
                        section,
                        start + i,
                        content,
                        snapshot,
                        PROCESSING_VERSION,
                        str(vector),
                    )
                    for i, (content, vector) in enumerate(zip(batch, embed(batch)))
                ]
                with conn.cursor() as cur:
                    cur.executemany(
                        "INSERT INTO chunks (doc_type, ticker, source, source_url, section, chunk_index, content, "
                        "data_version, processing_version, embedding) "
                        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::vector)",
                        rows,
                    )
            total += len(pieces)
            log.info(f"loaded {source}{' ' + section if section else ''}: {len(pieces)} chunks")

        # Index for fast nearest-neighbour search by cosine distance.
        conn.execute("CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops)")
        log.info(
            f"done: {total} chunks from snapshot {snapshot} in pgvector, index built"
        )  # committed when the `with` block exits


if __name__ == "__main__":
    main()
