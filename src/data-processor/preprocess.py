"""Chunk the pulled PTR PDFs and 10-Ks, embed each chunk, and load them into pgvector."""

import html
import json
import logging
import os
import re
from pathlib import Path

import psycopg
import requests
from pypdf import PdfReader

DATA = Path(os.environ.get("DATA_DIR", "/app/data/raw"))
EMBEDDER_URL = os.environ.get("EMBEDDER_URL", "http://model-deploy:8000")
WORDS_PER_CHUNK = 80  # roughly 3-5 sentences
BATCH_SIZE = 64  # chunks sent to the embedder per request
# Embedding on CPU runs ~7 chunks/s, so all 25 10-Ks (~22k chunks) would take ~50 min; start with the latest one each.
TEN_KS_PER_COMPANY = 1

log = logging.getLogger("data-processor")


def setup_logging():
    """Each step is one log line, printed and appended to logs/data-processor.log."""
    Path("logs").mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s data-processor %(message)s",
                        handlers=[logging.StreamHandler(), logging.FileHandler("logs/data-processor.log")])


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


def chunk(text):
    words = text.replace("\x00", " ").split()  # some PDFs contain NUL characters, which Postgres rejects
    return [" ".join(words[i : i + WORDS_PER_CHUNK]) for i in range(0, len(words), WORDS_PER_CHUNK)]


def documents():
    """Yield (doc_type, ticker, source path, text) for every pulled document."""
    for path in sorted(DATA.glob("house/ptr-pdfs/*/*.pdf")):
        yield "ptr", None, path, pdf_text(path)
    for company in sorted(DATA.glob("10k/*")):
        for path in newest(company.glob("*.htm"), TEN_KS_PER_COMPANY):
            yield "10-K", company.name, path, html_text(path)


def auth_headers():
    """On Cloud Run the embedder is private: send a Google identity token for this job's service account.
    Locally (USE_GCP_AUTH unset) no token is needed."""
    if os.environ.get("USE_GCP_AUTH") != "1":
        return {}
    token = requests.get("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity",
                         params={"audience": EMBEDDER_URL}, headers={"Metadata-Flavor": "Google"}, timeout=10).text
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
        # Skip the ~10 min embedding if this snapshot is already loaded; a new snapshot or REFRESH=1 rebuilds.
        if os.environ.get("REFRESH") != "1" and conn.execute("SELECT to_regclass('chunks')").fetchone()[0]:
            loaded = conn.execute("SELECT data_version, count(*) FROM chunks GROUP BY 1").fetchall()
            if loaded == [] or len(loaded) > 1 or loaded[0][0] != snapshot:
                log.info(f"database has {loaded or 'no chunks'}, rebuilding for snapshot {snapshot}")
            else:
                log.info(f"skipping, {loaded[0][1]} chunks from snapshot {snapshot} already loaded (set REFRESH=1 to rebuild)")
                return

        conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
        conn.execute("DROP TABLE IF EXISTS chunks")
        conn.execute("""CREATE TABLE chunks (
            id SERIAL PRIMARY KEY, doc_type TEXT, ticker TEXT, source TEXT, source_url TEXT,
            chunk_index INT, content TEXT, data_version TEXT, embedding VECTOR(384))""")
        log.info("created table chunks")

        total = 0
        for doc_type, ticker, path, text in documents():
            pieces = chunk(text)
            source = str(path.relative_to(DATA))
            source_url = files.get(source, {}).get("source_url")
            for start in range(0, len(pieces), BATCH_SIZE):
                batch = pieces[start : start + BATCH_SIZE]
                rows = [(doc_type, ticker, source, source_url, start + i, content, snapshot, str(vector))
                        for i, (content, vector) in enumerate(zip(batch, embed(batch)))]
                with conn.cursor() as cur:
                    cur.executemany("INSERT INTO chunks (doc_type, ticker, source, source_url, chunk_index, content, "
                                    "data_version, embedding) VALUES (%s, %s, %s, %s, %s, %s, %s, %s::vector)", rows)
            total += len(pieces)
            log.info(f"loaded {source}: {len(pieces)} chunks")

        # Index for fast nearest-neighbour search by cosine distance.
        conn.execute("CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops)")
        log.info(f"done: {total} chunks from snapshot {snapshot} in pgvector, index built")  # committed when the `with` block exits


if __name__ == "__main__":
    main()
