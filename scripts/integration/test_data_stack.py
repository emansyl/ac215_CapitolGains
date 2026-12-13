"""Opt-in real-container checks, invoked by scripts/run_data_tests.sh, outside the hermetic unit suite."""

import hashlib
import json
import math
import os
import subprocess
from pathlib import Path

import psycopg
import pytest
import requests

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = "real-data-ci-v1"
MODEL = "BAAI/bge-small-en-v1.5"
pytestmark = pytest.mark.integration
PASSAGES = [
    "Apple designs iPhones and sells smartphones, tablets and Mac computers to consumers.",
    "Microsoft faces cybersecurity risks. Hackers may breach cloud infrastructure and steal customer data.",
    "A congressional representative disclosed a purchase of NVIDIA stock in a periodic transaction report.",
]
QUERIES = [
    "Which company sells iPhones and Mac computers?",
    "What cybersecurity risks threaten Microsoft's cloud customer data?",
    "Which stock did the congressional representative purchase?",
]


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


@pytest.fixture(scope="session")
def stack():
    # Refuse to run accidentally against a developer's usual database or Compose project.
    project = os.environ.get("DATA_TEST_PROJECT", "")
    if not project.startswith("data-ci-"):
        pytest.fail("Run bash scripts/run_data_tests.sh to create the isolated test stack")
    return {
        "compose": [
            "docker",
            "compose",
            "--project-name",
            project,
            "--file",
            str(ROOT / "docker-compose.data-tests.yml"),
        ],
        "artifacts": Path(os.environ["DATA_TEST_ARTIFACTS"]),
        "raw": Path(os.environ["DATA_TEST_RAW"]),
        "database": os.environ["DATA_TEST_DATABASE_URL"],
        "embedder": os.environ["DATA_TEST_EMBEDDER_URL"],
        "web": os.environ["DATA_TEST_WEB_URL"],
    }


def embed(stack, texts, *, query=False):
    response = requests.post(stack["embedder"] + "/embed", json={"texts": texts, "is_query": query}, timeout=60)
    response.raise_for_status()
    vectors = response.json()["vectors"]
    assert len(vectors) == len(texts)
    for vector in vectors:
        assert len(vector) == 384
        assert all(isinstance(x, int | float) and math.isfinite(x) for x in vector)
        assert sum(x * x for x in vector) > 0
    return vectors


def test_real_embedding_model_and_vector_contract(stack):
    response = requests.get(stack["embedder"] + "/health", timeout=10)
    response.raise_for_status()
    assert response.json()["model"] == MODEL
    documents = embed(stack, PASSAGES)
    queries = embed(stack, QUERIES, query=True)
    assert documents[0] != documents[1], "Different passages must not receive a constant vector"
    write_json(
        stack["artifacts"] / "embedding.json",
        {"model": MODEL, "documents": len(documents), "queries": len(queries), "dimensions": 384},
    )


def test_real_embedding_retrieves_labeled_passages(stack):
    documents = embed(stack, PASSAGES)
    queries = embed(stack, QUERIES, query=True)
    results = []
    for expected, (query, vector) in enumerate(zip(QUERIES, queries, strict=True)):
        scores = [
            sum(a * b for a, b in zip(vector, doc, strict=True))
            / math.sqrt(sum(a * a for a in vector) * sum(b * b for b in doc))
            for doc in documents
        ]
        ranked = sorted(range(len(scores)), key=lambda i: scores[i], reverse=True)
        results.append(
            {"query": query, "expected_passage": expected, "ranked_passages": ranked, "cosine_scores": scores}
        )
    write_json(stack["artifacts"] / "retrieval.json", {"model": MODEL, "results": results})
    assert all(row["ranked_passages"][0] == row["expected_passage"] for row in results), results


def text_pdf(lines):
    """A tiny electronic PTR with a real PDF text layer, read by the production pypdf path."""
    escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for line in lines]
    content = "BT /F1 9 Tf 40 750 Td 12 TL " + " ".join(f"({line}) Tj T*" for line in escaped) + " ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    output = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(output))
        output += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(output)
    output += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    output += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    return output + f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def prepare_raw(raw):
    def series(values):
        return [
            {
                "start": f"{year - 1}-07-01",
                "end": f"{year}-06-30",
                "val": value,
                "filed": f"{year}-08-01",
                "form": "10-K",
            }
            for year, value in zip((2024, 2025), values, strict=True)
        ]

    xbrl = {
        "entityName": "Microsoft Corporation",
        "facts": {
            "us-gaap": {
                "Revenues": {"units": {"USD": series([100e9, 120e9])}},
                "NetIncomeLoss": {"units": {"USD": series([20e9, 30e9])}},
                "NetCashProvidedByUsedInOperatingActivities": {"units": {"USD": series([35e9, 40e9])}},
                "EarningsPerShareDiluted": {"units": {"USD/shares": series([3, 4])}},
            }
        },
    }
    # Every selected section clears the processor's 200-word minimum; topics remain distinct for ranking.
    sections = [
        (
            "1. Business",
            "Microsoft sells Windows operating systems and Office productivity software to business customers. ",
        ),
        ("1A. Risk Factors", PASSAGES[1] + " "),
        (
            "7. Management's Discussion and Analysis",
            "Revenue and operating cash flow increased as subscriptions grew during the fiscal year. ",
        ),
    ]
    html = "<html><body>" + "".join(f"<h2>Item {title}</h2><p>{text * 24}</p>" for title, text in sections[:1])
    html += (
        f"<h2>Item {sections[1][0]}</h2><p>{sections[1][1] * 24}</p><h2>Item 1B. Unresolved Staff Comments</h2>None."
    )
    html += f"<h2>Item {sections[2][0]}</h2><p>{sections[2][1] * 24}</p><h2>Item 7A. Quantitative Disclosures</h2></body></html>"
    ptr = text_pdf(["Microsoft Corporation - Common Stock (MSFT) [ST]", "S 01/05/2026 01/06/2026 $1,001 - $15,000"])
    files = [
        ("xbrl/MSFT.json", json.dumps(xbrl).encode(), {"type": "xbrl", "ticker": "MSFT"}),
        ("10k/MSFT/2025-06-30.htm", html.encode(), {"type": "10-K", "ticker": "MSFT"}),
        (
            "house/ptr-pdfs/2026/100.pdf",
            ptr,
            {"type": "ptr", "doc_id": "100", "member": "Fixture Member", "filing_date": "1/20/2026"},
        ),
    ]
    entries = []
    for name, content, metadata in files:
        path = raw / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        entries.append({"path": name, "source_url": f"https://example.test/{name}", **metadata})
    write_json(raw / "manifest.json", {"snapshot_id": SNAPSHOT, "files": entries})


def run_processor(stack, name, *options, success=True):
    log_path = stack["artifacts"] / f"{name}.log"
    with log_path.open("w") as log:
        result = subprocess.run(
            [*stack["compose"], "run", "--rm", "--no-deps", "-T", *options, "processor"],
            cwd=ROOT,
            stdout=log,
            stderr=subprocess.STDOUT,
            timeout=120,
            check=False,
        )
    output = log_path.read_text()
    assert (result.returncode == 0) == success, output
    return output


def database_state(stack):
    with psycopg.connect(stack["database"], connect_timeout=5) as conn:
        reports = conn.execute("SELECT * FROM reports ORDER BY ticker").fetchall()
        chunks = conn.execute("SELECT * FROM chunks ORDER BY id").fetchall()
    return {"reports": reports, "chunks": chunks}


@pytest.fixture(scope="session")
def loaded(stack):
    prepare_raw(stack["raw"])
    run_processor(stack, "processor-first")
    return database_state(stack)


def test_processor_loads_reports_and_trade_source_links(stack, loaded):
    assert len(loaded["reports"]) == 1
    ticker, company, report, facts, trades, snapshot = loaded["reports"][0]
    assert (ticker, company, snapshot) == ("MSFT", "Microsoft Corporation", SNAPSHOT)
    assert report["fiscal_year"] == "FY2025"
    assert report["series"]["revenue"][-1]["value"] == 120e9
    assert {kpi["key"] for kpi in report["kpis"]} == {"revenue", "net_margin", "operating_cash_flow", "eps_diluted"}
    assert report["sources"] == {
        "xbrl": "https://example.test/xbrl/MSFT.json",
        "ten_k": "https://example.test/10k/MSFT/2025-06-30.htm",
    }
    assert len(report["trades"]) == 1
    trade = report["trades"][0]
    assert (trade["member"], trade["type"], trade["days_to_disclose"]) == ("Fixture Member", "Sell", 15)
    assert trade["source_url"] == "https://example.test/house/ptr-pdfs/2026/100.pdf"
    assert "Fixture Member" in trades and "Revenue" in facts
    write_json(stack["artifacts"] / "processed-report.json", report)


def test_processor_persists_real_vectors_and_chunk_metadata(stack, loaded):
    with psycopg.connect(stack["database"], connect_timeout=5) as conn:
        rows = conn.execute(
            "SELECT doc_type, ticker, source, source_url, section, chunk_index, data_version, vector_dims(embedding), embedding::text FROM chunks ORDER BY id"
        ).fetchall()
        indexes = conn.execute("SELECT indexdef FROM pg_indexes WHERE tablename = 'chunks'").fetchall()
    assert len(rows) >= 10
    assert {row[4] for row in rows} == {"Item 1", "Item 1A", "Item 7", None}
    assert len({(row[2], row[4], row[5]) for row in rows}) == len(rows)
    for _, _, source, url, _, _, version, dimensions, vector in rows:
        assert url == f"https://example.test/{source}"
        assert version == SNAPSHOT and dimensions == 384
        assert all(math.isfinite(x) for x in json.loads(vector))
    assert any("USING hnsw" in definition for (definition,) in indexes)
    write_json(
        stack["artifacts"] / "database.json",
        {
            "snapshot": SNAPSHOT,
            "reports": len(loaded["reports"]),
            "chunks": len(rows),
            "dimensions": 384,
            "hnsw_index": True,
        },
    )


def test_processed_data_is_searchable_through_actual_frontend(stack, loaded):
    report = requests.get(stack["web"] + "/api/report/MSFT", timeout=15)
    report.raise_for_status()
    assert report.json()["data_version"] == SNAPSHOT
    assert report.json()["trades"][0]["member"] == "Fixture Member"
    response = requests.post(stack["web"] + "/api/search", json={"query": QUERIES[1], "ticker": "MSFT"}, timeout=30)
    response.raise_for_status()
    body = response.json()
    write_json(stack["artifacts"] / "frontend-search.json", body)
    assert body["data_version"] == SNAPSHOT
    assert body["results"][0]["section"] == "Item 1A"
    assert body["results"][0]["source_url"] == "https://example.test/10k/MSFT/2025-06-30.htm"


def test_same_snapshot_does_not_duplicate_or_reembed_chunks(stack, loaded):
    output = run_processor(stack, "processor-rerun")
    assert "already loaded" in output
    after = database_state(stack)
    assert after == loaded, "A repeated snapshot must preserve every chunk ID, vector and report"
    digest = hashlib.sha256(json.dumps(after, sort_keys=True).encode()).hexdigest()
    write_json(
        stack["artifacts"] / "idempotence.json",
        {"unchanged": True, "state_sha256": digest, "chunks": len(after["chunks"])},
    )


def test_failed_refresh_rolls_back_real_database(stack, loaded):
    output = run_processor(
        stack, "processor-failed-refresh", "-e", "REFRESH=1", "-e", "EMBEDDER_URL=http://127.0.0.1:1", success=False
    )
    assert "requests.exceptions.ConnectionError" in output
    assert database_state(stack) == loaded, "A failed refresh must leave the previous committed data intact"
