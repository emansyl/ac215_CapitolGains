"""One prompt format for training, evaluation and serving, so they can never drift apart."""

import re

from trade_matcher.schema import ASSET_TYPE_CODES

NONE = "NONE"
ANSWER = re.compile(r"([A-Z]{1,5}(?:\.[A-Z]{1,2})?|NONE)")  # the whole first line, nothing else


def build_prompt(asset_text: str, asset_type_code: str | None = None, candidates: list[dict] | None = None) -> str:
    """candidates: the rule matcher's top-5 SEC companies by name. The model reads the asset text and picks one,
    writes a ticker it knows that isn't listed (e.g. OTC ADRs), or NONE. Retrieval + a small LLM as the judge."""
    kind = ASSET_TYPE_CODES.get(asset_type_code or "", "unknown")
    lines = [
        "Give the stock ticker for this asset from a U.S. House trade report, or NONE if it has no listed ticker.",
        f"Asset: {asset_text.strip()}",
        f"Asset type: {kind}",
    ]
    if candidates:
        lines.append("Closest SEC-listed companies:")
        lines += [f"- {c['ticker']}: {c['name']}" for c in candidates]
    lines.append("Ticker:")
    return "\n".join(lines)


def target(label: str) -> str:
    """What the model is trained to write after the prompt (leading space, then a newline to stop on)."""
    return f" {label}\n"


def parse_output(text: str) -> str | None:
    """Model output -> ticker, None for NONE, or None for garbage (callers flag that as unsure)."""
    m = ANSWER.fullmatch(first_line(text))
    if not m or m[1] == NONE:
        return None
    return m[1]


def is_valid_answer(text: str) -> bool:
    return ANSWER.fullmatch(first_line(text)) is not None


def first_line(text: str) -> str:
    stripped = text.strip()
    return stripped.splitlines()[0].strip().upper() if stripped else ""
