"""Shared fixtures: a tiny but real data/raw folder (manifest, XBRL, two 10-Ks, one text PDF), an in-memory stand-in
for the Postgres connection, and a fake embedder. Nothing here touches the network or a real database."""

import json
from collections import Counter

import pytest

import preprocess

SNAPSHOT = "snap0123abcd"
WORDS = ["revenue", "growth", "widgets", "demand", "supply", "customers", "margin", "cash", "products", "services"]


def filler(n, offset=0):
    return " ".join(WORDS[(i + offset) % len(WORDS)] for i in range(n))


def make_pdf(lines):
    """A one-page PDF whose text layer holds `lines` (Helvetica, one line each), built by hand so no PDF library
    is needed to write it. pypdf extracts the text back like it does for an electronic House PTR."""

    def esc(s):
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content = "BT /F1 9 Tf 40 750 Td 12 TL " + " ".join(f"({esc(line)}) Tj T*" for line in lines) + " ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
            "/Resources << /Font << /F1 5 0 R >> >> >>"
        ),
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def fact(start, end, val, filed):
    return {"start": start, "end": end, "val": val, "filed": filed, "form": "10-K"}


def xbrl_facts():
    """Five fiscal years for Acme: revenue dips in FY2023, so the report has a decline flag."""
    years = [2021, 2022, 2023, 2024, 2025]
    revenue = [300e9, 380e9, 370e9, 390e9, 410e9]
    income = [60e9, 95e9, 90e9, 92e9, 100e9]
    cash = [80e9, 110e9, 105e9, 118e9, 120e9]
    eps = [3.5, 5.6, 5.5, 5.9, 6.4]

    def series(values, filed=None):
        return [fact(f"{y - 1}-09-27", f"{y}-09-26", v, filed or f"{y}-11-01") for y, v in zip(years, values)]

    return {
        "entityName": "Acme Inc.",
        "facts": {
            "us-gaap": {
                "Revenues": {"units": {"USD": series(revenue)}},
                "NetIncomeLoss": {"units": {"USD": series(income)}},
                "NetCashProvidedByUsedInOperatingActivities": {"units": {"USD": series(cash)}},
                "EarningsPerShareDiluted": {"units": {"USD/shares": series(eps, filed="2025-11-01")}},  # restated
            }
        },
    }


def ten_k_html(year):
    toc = "".join(
        f"<tr><td>Item {i}.</td><td>{t}</td></tr>"
        for i, t in [("1", "Business"), ("1A", "Risk Factors"), ("7", "Management’s Discussion"), ("8", "Financial")]
    )
    return (
        "<html><head><style>p {color: red}</style></head><body><ix:header>dei:EntityName Acme</ix:header>"
        f"<table>{toc}</table>"
        f"<p>Item 1. Business</p><p>Acme {year} makes widgets. {filler(300)}</p>"
        f"<p>See Item 1A. Risk Factors on pages 9-31.</p>"
        f"<p>Item 1A. Risk Factors</p><p>Demand may fall. {filler(250, 3)}</p>"
        f"<p>Item 1B. Unresolved Staff Comments</p><p>None.</p>"
        f"<p>Item 7. Management&#8217;s Discussion and Analysis</p><p>Revenue grew. {filler(330, 5)}</p>"
        f"<p>Item 7A. Quantitative and Qualitative Disclosures</p><p>{filler(40)}</p>"
        "<script>var bot = 1;</script></body></html>"
    )


PTR_LINES = [
    "Apple Inc. - Common Stock (ACME) [ST]",
    "P 01/05/2026 01/06/2026 $1,001 - $15,000",
    "Acme Inc. - Common Stock (ACME) [ST] S (partial) 12/15/2025 12/16/2025 $100,001 -",
    "$250,000",
    "Acme Inc. (ACME) [OP] E 01/10/2026 01/10/2026 Over $50,000,000",
    "Tesla Inc. (TSLA) [ST] P 01/07/2026 01/07/2026 $1,001 - $15,000",
]


@pytest.fixture
def raw_data(tmp_path, monkeypatch):
    """data/raw with one ticker (ACME): XBRL facts, two 10-Ks (only the newest gets embedded), one PTR PDF."""
    data = tmp_path / "raw"
    files = {
        "xbrl/ACME.json": (json.dumps(xbrl_facts()).encode(), {"type": "xbrl", "ticker": "ACME"}),
        "10k/ACME/2024-09-28.htm": (ten_k_html(2024).encode(), {"type": "10-K", "ticker": "ACME"}),
        "10k/ACME/2025-09-27.htm": (ten_k_html(2025).encode(), {"type": "10-K", "ticker": "ACME"}),
        "house/ptr-pdfs/2026/100.pdf": (
            make_pdf(PTR_LINES),
            {"type": "ptr", "doc_id": "100", "member": "Ann Lee", "filing_date": "1/20/2026", "tickers": ["ACME"]},
        ),
    }
    entries = []
    for path, (content, meta) in files.items():
        (data / path).parent.mkdir(parents=True, exist_ok=True)
        (data / path).write_bytes(content)
        entries.append({"path": path, **meta, "source_url": f"https://example.test/{path}"})
    (data / "manifest.json").write_text(json.dumps({"snapshot_id": SNAPSHOT, "files": entries}))
    monkeypatch.setattr(preprocess, "DATA", data)
    return data


class Result:
    def __init__(self, rows):
        self.rows = rows

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows


class FakeDB:
    """What the processor's SQL does to the database, kept in Python lists. The connection is one transaction:
    leaving it with an exception restores the state from before (like psycopg's `with connect()` rollback)."""

    def __init__(self):
        self.reports = {}
        self.chunks = []
        self.chunks_table = False
        self.indexed = False
        self.statements = []

    def state(self):
        return (dict(self.reports), list(self.chunks), self.chunks_table, self.indexed)

    def connect(self, url):
        assert url == "postgresql://test"
        return FakeConnection(self)


class FakeCursor:
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def executemany(self, sql, rows):
        assert sql.startswith("INSERT INTO chunks")
        self.db.chunks.extend(rows)


class FakeConnection:
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        self.saved = self.db.state()
        return self

    def __exit__(self, exc_type, *exc):
        if exc_type is not None:
            self.db.reports, self.db.chunks, self.db.chunks_table, self.db.indexed = self.saved
        return False

    def cursor(self):
        return FakeCursor(self.db)

    def execute(self, sql, params=None):
        db = self.db
        db.statements.append(sql)
        if sql.startswith("DROP TABLE IF EXISTS reports"):
            db.reports = {}
        elif sql.startswith("INSERT INTO reports"):
            db.reports[params[0]] = params
        elif "to_regclass('chunks')" in sql:
            return Result([("chunks" if db.chunks_table else None,)])
        elif "information_schema.columns" in sql:
            return Result([(1,)])
        elif sql.startswith("SELECT data_version, processing_version"):
            return Result([(*key, n) for key, n in Counter((r[7], r[8]) for r in db.chunks).items()])
        elif sql.startswith("DROP TABLE IF EXISTS chunks"):
            db.chunks, db.chunks_table, db.indexed = [], False, False
        elif sql.lstrip().startswith("CREATE TABLE chunks"):
            db.chunks_table = True
        elif sql.startswith("CREATE INDEX ON chunks"):
            db.indexed = True
        return Result([])


class FakeEmbedder:
    """Stands in for model-deploy's POST /embed: a 384-number vector per text, derived from the text."""

    def __init__(self, fail_after=None):
        self.batches = []
        self.fail_after = fail_after

    def post(self, url, json, headers, timeout):
        assert url.endswith("/embed")
        if self.fail_after is not None and len(self.batches) >= self.fail_after:
            raise RuntimeError("embedder went away")
        self.batches.append(json["texts"])
        vectors = [[(len(t) % 97) / 97] * 384 for t in json["texts"]]
        return type("Resp", (), {"raise_for_status": lambda self: None, "json": lambda self: {"vectors": vectors}})()


@pytest.fixture
def fake_db(monkeypatch, tmp_path):
    db = FakeDB()
    monkeypatch.setattr(preprocess.psycopg, "connect", db.connect)
    monkeypatch.setenv("DATABASE_URL", "postgresql://test")
    monkeypatch.delenv("REFRESH", raising=False)
    monkeypatch.delenv("USE_GCP_AUTH", raising=False)
    monkeypatch.chdir(tmp_path)  # setup_logging writes logs/ into the working directory
    return db


@pytest.fixture
def embedder(monkeypatch):
    fake = FakeEmbedder()
    monkeypatch.setattr(preprocess.requests, "post", fake.post)
    return fake


@pytest.fixture
def processed(raw_data, fake_db, embedder):
    """The database after one full processor run on the fixture data."""
    preprocess.main()
    return fake_db
