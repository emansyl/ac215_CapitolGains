"""Chunk the pulled PTR PDFs and 10-Ks, embed each chunk, and load them into pgvector."""

import html
import logging
import os
import re
from pathlib import Path

import psycopg
import requests
from pypdf import PdfReader

DATA = Path("/app/data/raw")
EMBEDDER_URL = os.environ.get("EMBEDDER_URL", "http://embedder:8000")
DATABASE_URL = os.environ["DATABASE_URL"]
WORDS_PER_CHUNK = 80  # roughly 3-5 sentences
BATCH_SIZE = 64  # chunks sent to the embedder per request
# Embedding on CPU runs ~7 chunks/s, so all 25 10-Ks (~22k chunks) would take ~50 min; start with the latest one each.
TEN_KS_PER_COMPANY = 1

Path("/app/logs").mkdir(exist_ok=True)
logging.basicConfig(level=logging.INFO, format="%(asctime)s preprocess %(message)s",
                    handlers=[logging.StreamHandler(), logging.FileHandler("/app/logs/preprocess.log")])
log = logging.getLogger("preprocess")


def pdf_text(path):
    return " ".join(page.extract_text() or "" for page in PdfReader(path).pages)


def html_text(path):
    raw = path.read_text(errors="ignore")
    raw = re.sub(r"(?is)<(script|style|ix:header).*?</\1>", " ", raw)  # drop code and hidden XBRL data
    return html.unescape(re.sub(r"(?s)<[^>]+>", " ", raw))  # drop the remaining tags


def chunk(text):
    words = text.replace("\x00", " ").split()  # some PDFs contain NUL characters, which Postgres rejects
    return [" ".join(words[i : i + WORDS_PER_CHUNK]) for i in range(0, len(words), WORDS_PER_CHUNK)]


def documents():
    """Yield (doc_type, ticker, source path, text) for every pulled document."""
    for path in sorted(DATA.glob("house/ptr-pdfs/*/*.pdf")):
        yield "ptr", None, path, pdf_text(path)
    for company in sorted(DATA.glob("10k/*")):
        for path in sorted(company.glob("*.htm"))[-TEN_KS_PER_COMPANY:]:  # files are named by date, newest last
            yield "10-K", company.name, path, html_text(path)


def embed(texts):
    resp = requests.post(f"{EMBEDDER_URL}/embed", json={"texts": texts}, timeout=300)
    resp.raise_for_status()
    return resp.json()["vectors"]


def main():
    # The whole load is one transaction: if it fails partway, the previous table is kept untouched.
    with psycopg.connect(DATABASE_URL) as conn:
        # Skip the ~10 min embedding if chunks are already loaded; REFRESH=1 forces a rebuild.
        if os.environ.get("REFRESH") != "1" and conn.execute("SELECT to_regclass('chunks')").fetchone()[0]:
            count = conn.execute("SELECT count(*) FROM chunks").fetchone()[0]
            if count:
                log.info(f"skipping, {count} chunks already loaded (set REFRESH=1 to rebuild)")
                return

        conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
        conn.execute("DROP TABLE IF EXISTS chunks")
        conn.execute("""CREATE TABLE chunks (
            id SERIAL PRIMARY KEY, doc_type TEXT, ticker TEXT, source TEXT,
            chunk_index INT, content TEXT, embedding VECTOR(384))""")
        log.info("created table chunks")

        total = 0
        for doc_type, ticker, path, text in documents():
            pieces = chunk(text)
            source = str(path.relative_to(DATA))
            for start in range(0, len(pieces), BATCH_SIZE):
                batch = pieces[start : start + BATCH_SIZE]
                rows = [(doc_type, ticker, source, start + i, content, str(vector))
                        for i, (content, vector) in enumerate(zip(batch, embed(batch)))]
                with conn.cursor() as cur:
                    cur.executemany("INSERT INTO chunks (doc_type, ticker, source, chunk_index, content, embedding) "
                                    "VALUES (%s, %s, %s, %s, %s, %s::vector)", rows)
            total += len(pieces)
            log.info(f"loaded {source}: {len(pieces)} chunks")

        # Index for fast nearest-neighbour search by cosine distance.
        conn.execute("CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops)")
        log.info(f"done: {total} chunks in pgvector, index built")  # committed when the `with` block exits


if __name__ == "__main__":
    main()
