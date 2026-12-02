"""Shared fixtures. Everything here is built in memory or read from tests/fixtures: no network, no downloads, no GPU.

Test taxonomy (Lecture 13), registered in pyproject.toml with --strict-markers:
    uv run pytest -m unit            functions in isolation
    uv run pytest -m integration     modules together: CLI steps, API + snapshot loader, files on disk
    uv run pytest -m smoke           does it start and answer at all (tiny model, real startup path)
    uv run pytest -m acceptance      user stories through the HTTP API (+ the OpenAPI contract)
    uv run pytest -m quality         golden-set thresholds, frozen metrics, promotion gate
    uv run pytest -m property        Hypothesis property-based tests
    uv run pytest -m "not slow"      skip the two tiny training runs
    TM_REAL_MODEL_DIR=<run folder> uv run pytest -m realweights   the real fine-tuned model on the golden set
"""

import json
import os
from pathlib import Path

import pytest
from hypothesis import settings

from trade_matcher.rules import RuleMatcher, normalize_name, sec_companies

FIXTURES = Path(__file__).parent / "fixtures"

# Deterministic by default so CI never flakes on a new random example; HYPOTHESIS_PROFILE=dev explores more.
settings.register_profile("ci", derandomize=True, deadline=None, max_examples=100)
settings.register_profile("dev", deadline=None, max_examples=1000)
settings.load_profile(os.environ.get("HYPOTHESIS_PROFILE", "ci"))

# A handful of SEC company names -> tickers, standing in for the 10,000-row company_tickers.json.
COMPANIES = {
    "Apple Inc.": "AAPL",
    "MICROSOFT CORP": "MSFT",
    "NVIDIA CORP": "NVDA",
    "Berkshire Hathaway Inc.": "BRK.B",
    "Alphabet Inc.": "GOOGL",
    "Fifth Third Bancorp": "FITB",
    "Kroger Co": "KR",
    "Broadcom Inc.": "AVGO",
    "Marathon Petroleum Corp": "MPC",
}


@pytest.fixture(scope="session")
def companies():
    return {normalize_name(name): ticker for name, ticker in COMPANIES.items()}


@pytest.fixture(scope="session")
def rules(companies):
    return RuleMatcher(companies)


@pytest.fixture(scope="session")
def tiny():
    """(model, tokenizer): 2-layer Qwen2 with random weights + character tokenizer. Proves the code runs."""
    from trade_matcher.model import TINY, load_base

    return load_base(TINY, "cpu")


def make_examples(n_companies=12, rows_each=3):
    """Labeled examples shaped like dataset.label_rows output."""
    out = []
    for c in range(n_companies):
        for r in range(rows_each):
            out.append(
                {
                    "input": f"Company{c} Inc. - Common Stock v{r}",
                    "asset_type_code": "ST",
                    "label": f"T{c}"[:5],
                    "group": f"company{c}",
                    "had_ticker": True,
                }
            )
    out.append(
        {
            "input": "US Treasury Bill",
            "asset_type_code": "GS",
            "label": "NONE",
            "group": "us treasury bill",
            "had_ticker": False,
        }
    )
    return out


@pytest.fixture(scope="session")
def golden_rows():
    """~45 hand-labeled PTR asset strings (ticker hidden, as the model sees them) -> expected ticker or NONE."""
    return [json.loads(line) for line in (FIXTURES / "golden_set.jsonl").read_text().splitlines() if line.strip()]


@pytest.fixture(scope="session")
def golden_rules():
    """Rule matcher over a 637-row slice of the SEC company list: every golden company, its other share classes and
    preferreds (GOOG after GOOGL, BRK-A after BRK-B), look-alikes (Apple Hospitality REIT, BlackRock muni funds) and
    400 random SEC companies as distractors. Order is the SEC file's, so the first-ticker-per-name rule still applies."""
    return RuleMatcher(sec_companies(str(FIXTURES / "sec_company_tickers_golden.json")))


def pytest_collection_modifyitems(config, items):
    """`realweights` tests need the real fine-tuned model (~1 GB base weights + adapter): opt in with
    TM_REAL_MODEL_DIR=<run folder holding adapter/ and serving.json>, e.g. outputs/trade-matcher/rag-v1."""
    if os.environ.get("TM_REAL_MODEL_DIR"):
        return
    skip = pytest.mark.skip(reason="set TM_REAL_MODEL_DIR to a trained run folder to run real-weights tests")
    for item in items:
        if "realweights" in item.keywords:
            item.add_marker(skip)
