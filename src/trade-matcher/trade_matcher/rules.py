"""Rule-based baseline: the "crappiest model that works", which every other model has to beat.

1. A ticker written in parentheses, "(AAPL)" or "(BRK.B)", is taken as-is (method "explicit"; certain).
2. Asset types that never have a listed ticker (Treasuries, bonds, crypto, private funds...) -> None (certain).
3. Otherwise fuzzy-match the company name against the SEC's list of ~10,000 listed companies. Name matches are
   never certain, so they come back unsure=True.
"""

import json
import logging
import os
import re
from functools import lru_cache
from pathlib import Path

import requests
from rapidfuzz import fuzz, process

from trade_matcher.schema import TICKERED_CODES, Match

log = logging.getLogger(__name__)

SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
TICKER_IN_PARENS = re.compile(r"\(([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\)")
NOT_TICKERS = {"SP", "DC", "JT", "OWNER", "PARTIAL", "ETF", "ADR", "REIT", "LLC", "LP", "INC", "USD", "IRA", "NEW"}
# Words that describe the security, not the company; removed before fuzzy matching.
SECURITY_WORDS = re.compile(
    r"\b(common stock|ordinary shares?|class [a-c]|american depositary shares?|ads|adr|sponsored|"
    r"new|cmn|com|shs|stock|shares?|units?|warrants?|preferred|depositary)\b",
    re.IGNORECASE,
)
SUFFIXES = re.compile(
    r"\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|the|n\.?v|s\.?a)\b\.?",
    re.IGNORECASE,
)
MIN_SCORE = 80  # chosen on the val split (best val F1 for the baseline)


def explicit_ticker(asset_text: str) -> str | None:
    for candidate in reversed(TICKER_IN_PARENS.findall(asset_text)):  # the ticker is usually the last (...)
        if candidate not in NOT_TICKERS:
            return candidate.replace("-", ".")
    return None


def mask_ticker(asset_text: str) -> str:
    """The asset text with any "(TICKER)" removed: the model's input, so it has to read the company name."""
    return " ".join(TICKER_IN_PARENS.sub(" ", asset_text).split()).strip(" -")


def normalize_name(name: str) -> str:
    """Lowercase company name without security words, legal suffixes or punctuation. Repeated until stable, so it is
    idempotent: punctuation removal can expose a word the first pass missed ("Class-A" -> "class a", "Foo_Inc" ->
    "foo inc"). On the real corpus and SEC list the second pass changes nothing; it only fixes those edge cases."""
    out = _normalize_once(name)
    while (again := _normalize_once(out)) != out:  # each pass only deletes words, so this ends
        out = again
    return out


def _normalize_once(name: str) -> str:
    name = SECURITY_WORDS.sub(" ", name.replace("&", " and "))
    name = SUFFIXES.sub(" ", name)
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", name.lower()).split())


def cache_dir() -> Path:
    root = Path(os.environ.get("APP_ROOT") or Path(__file__).resolve().parents[3])
    return root / "data" / "raw" / "sec"


@lru_cache(maxsize=1)
def sec_companies(path: str | None = None) -> dict[str, str]:
    """normalized company name -> ticker, from the SEC's company_tickers.json (downloaded once, then cached)."""
    file = Path(path) if path else cache_dir() / "company_tickers.json"
    if not file.exists():
        agent = os.environ.get("SEC_USER_AGENT", "CapitolGains research capitolgains@example.com")
        resp = requests.get(SEC_TICKERS_URL, headers={"User-Agent": agent}, timeout=60)
        resp.raise_for_status()
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(resp.content)
    rows = json.loads(file.read_text()).values()
    names: dict[str, str] = {}
    for row in rows:  # the file lists the main share class first; keep the first ticker per name
        names.setdefault(normalize_name(row["title"]), row["ticker"].replace("-", "."))
    return names


def name_score(a: str, b: str, **_) -> float:
    """token_set rewards one name containing the other ("zions bancorporation" in "zions bancorporation national
    association"); token_sort penalizes extra words, so a short generic name ("bancorp") doesn't win ties."""
    return 0.5 * fuzz.token_set_ratio(a, b) + 0.5 * fuzz.token_sort_ratio(a, b)


class RuleMatcher:
    def __init__(self, companies: dict[str, str] | None = None):
        self.companies = companies if companies is not None else sec_companies()
        self.choices = list(self.companies)

    def candidates(self, asset_text: str, k: int = 5) -> list[dict]:
        """Top-k SEC companies by name similarity: the shortlist the fine-tuned model chooses from.
        On val+test, the right ticker is in the top 5 for 99% of rows whose ticker is in the SEC list."""
        name = normalize_name(mask_ticker(asset_text or ""))
        if not name:
            return []
        found = process.extract(name, self.choices, scorer=name_score, limit=k)
        return [{"ticker": self.companies[c], "name": c, "score": round(s, 1)} for c, s, _ in found]

    def match(self, asset_text: str, asset_type_code: str | None = None, use_explicit: bool = True) -> Match:
        asset_text = (asset_text or "").strip()
        if not asset_text:
            return Match(ticker=None, unsure=True, method="rules")
        if use_explicit and (ticker := explicit_ticker(asset_text)):
            return Match(ticker=ticker, asset_type=asset_type_code, method="explicit")
        if asset_type_code and asset_type_code not in TICKERED_CODES:
            return Match(ticker=None, asset_type=asset_type_code, method="rules")
        name = normalize_name(mask_ticker(asset_text))
        if not name:
            return Match(ticker=None, asset_type=asset_type_code, unsure=True, method="rules")
        best = process.extractOne(name, self.choices, scorer=name_score, score_cutoff=MIN_SCORE)
        if best is None:
            return Match(ticker=None, asset_type=asset_type_code, unsure=True, method="rules")
        choice, score, _ = best
        return Match(
            ticker=self.companies[choice],
            asset_type=asset_type_code,
            unsure=True,  # a name match is a guess, however close (MS1: never present a guess as fact)
            method="rules",
            extra={"score": round(score, 1)},
        )
