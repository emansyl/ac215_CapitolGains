"""Shared fixtures. Everything here is built in memory: no network, no downloads, no GPU."""

import pytest

from trade_matcher.rules import RuleMatcher, normalize_name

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
