"""Property-based tests (Hypothesis): invariants that must hold for every input, not just the examples we thought of."""

import hashlib
import json
import re
import string
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from hypothesis import HealthCheck, assume, example, given, settings
from hypothesis import strategies as st

from trade_matcher import api
from trade_matcher.evaluate import evaluate, score
from trade_matcher.extract import normalize_amount
from trade_matcher.member_index import build_snapshot, directory_page, member_id_for, member_trade_page
from trade_matcher.prompt import parse_output, target
from trade_matcher.rules import NOT_TICKERS, TICKER_IN_PARENS, RuleMatcher, explicit_ticker, mask_ticker, normalize_name

pytestmark = [pytest.mark.property, pytest.mark.unit]

UPPER = string.ascii_uppercase
tickers = st.builds(
    lambda base, cls: base + (f".{cls}" if cls else ""),
    st.text(UPPER, min_size=1, max_size=5),
    st.one_of(st.none(), st.text(UPPER, min_size=1, max_size=2)),
)
# Asset-text-like strings: letters, digits, the punctuation PTRs use, and the occasional "(...)".
asset_alphabet = string.ascii_letters + string.digits + " .,&-'/()%$"
asset_texts = st.text(asset_alphabet, max_size=80)
ascii_names = st.text(string.ascii_letters + string.digits + " .,&-_'/", max_size=60)


# ---------- ticker masking ----------


@given(name=asset_texts, ticker=tickers)
def test_masked_text_never_contains_the_printed_ticker(name, ticker):
    text = f"{name} ({ticker})"
    masked = mask_ticker(text)
    assert f"({ticker})" not in masked
    assert TICKER_IN_PARENS.search(masked) is None  # no "(TICKER)" of any kind survives
    assert explicit_ticker(masked) is None  # so the model (and baseline) can't read the answer


@given(text=asset_texts)
def test_mask_is_idempotent_and_tidy(text):
    once = mask_ticker(text)
    assert mask_ticker(once) == once
    assert once == once.strip(" -") and "  " not in once


@given(name=asset_texts, ticker=tickers)
def test_explicit_ticker_reads_the_last_parenthesized_ticker(name, ticker):
    assume(ticker not in NOT_TICKERS)
    assert explicit_ticker(f"{name} ({ticker})") == ticker


# ---------- name normalization ----------


@given(name=ascii_names)
@example(name="Alphabet Inc. Class-A")  # found while writing this property: punctuation removal exposed "class a"
@example(name="Foo_Inc")  # "_" is a word character, so \binc\b missed it on the first pass
def test_normalize_name_is_idempotent(name):
    once = normalize_name(name)
    assert normalize_name(once) == once


@given(name=ascii_names)
def test_normalize_name_is_case_insensitive_and_clean(name):
    out = normalize_name(name)
    assert out == normalize_name(name.upper()) == normalize_name(name.lower())
    assert re.fullmatch(r"([a-z0-9]+( [a-z0-9]+)*)?", out)


@given(name=ascii_names, suffix=st.sampled_from(["Inc.", "Corp", "Corporation", "Co.", "Ltd", "PLC", "Holdings"]))
def test_legal_suffixes_do_not_change_the_name(name, suffix):
    assert normalize_name(f"{name} {suffix}") == normalize_name(name)


# ---------- amount ranges ----------


def bounds(amount: str) -> tuple[int, int]:
    """'$1,001 - $15,000' -> (1001, 15000); 'Over $1,000,000' -> (1000000, 1000000)."""
    numbers = [int(n.replace(",", "")) for n in re.findall(r"\$([\d,]+)", amount)]
    return numbers[0], numbers[-1]


money = st.integers(min_value=1, max_value=50_000_000)
spaces = st.sampled_from(["", " ", "  ", "\n", " \n "])


@given(low=money, width=st.integers(0, 50_000_000), before=spaces, after=spaces)
def test_amount_range_normalizes_and_keeps_its_bounds(low, width, before, after):
    high = low + width
    raw = f"${low:,}{before}-{after}${high:,}"
    out = normalize_amount(raw)
    assert out == f"${low:,} - ${high:,}"
    assert normalize_amount(out) == out  # idempotent
    lo, hi = bounds(out)
    assert (lo, hi) == (low, high) and lo <= hi


@given(a=money, b=money)
def test_amount_bounds_are_monotone(a, b):
    """A range that starts higher never parses to a lower floor: sorting by the normalized text's bounds is sound."""
    low, high = sorted((a, b))
    ra, rb = normalize_amount(f"${low:,} - ${high:,}"), normalize_amount(f"${high:,} - ${high + 1:,}")
    assert bounds(ra)[0] <= bounds(rb)[0] and bounds(ra)[1] <= bounds(rb)[1]


@given(amount=money)
def test_over_amounts_pass_through(amount):
    assert normalize_amount(f"Over  ${amount:,}") == f"Over ${amount:,}"


# ---------- SEC shortlist ----------

words = st.text(string.ascii_lowercase, min_size=2, max_size=8)
company_names = st.lists(words, min_size=1, max_size=3).map(" ".join).map(normalize_name).filter(bool)


@st.composite
def company_lists(draw):
    names = draw(st.lists(company_names, min_size=1, max_size=25, unique_by=lambda n: tuple(sorted(n.split()))))
    # Letter-only tickers, so "(TICKER)" in the asset text is recognized and masked like a real one.
    return {n: "X" + "".join(UPPER[int(d)] for d in str(i)) for i, n in enumerate(names)}


@settings(suppress_health_check=[HealthCheck.too_slow])
@given(companies=company_lists(), text=asset_texts)
def test_shortlist_has_at_most_five_and_is_deterministic(companies, text):
    m = RuleMatcher(companies)
    first = m.candidates(text)
    assert len(first) <= 5
    assert first == m.candidates(text) == RuleMatcher(dict(companies)).candidates(text)
    assert all(c["name"] in companies and c["ticker"] == companies[c["name"]] for c in first)
    scores = [c["score"] for c in first]
    assert scores == sorted(scores, reverse=True) and all(0 <= s <= 100 for s in scores)


@settings(suppress_health_check=[HealthCheck.too_slow])
@given(companies=company_lists(), data=st.data())
def test_shortlist_contains_the_exact_name_match(companies, data):
    name = data.draw(st.sampled_from(sorted(companies)))
    text = f"{name.title()} Inc. - Common Stock ({companies[name]})"
    shortlist = RuleMatcher(companies).candidates(text)
    assert companies[name] in [c["ticker"] for c in shortlist]
    assert shortlist[0]["score"] == 100


# ---------- prompt answers ----------


@given(ticker=tickers)
def test_parse_output_round_trips_the_training_target(ticker):
    assert parse_output(target(ticker)) == ticker
    assert parse_output(target("NONE")) is None


# ---------- evaluation metrics ----------

labels = st.one_of(st.none(), st.sampled_from(["AAPL", "MSFT", "NVDA", "GOOGL"]))


@st.composite
def scored(draw):
    n = draw(st.integers(0, 40))
    preds = draw(st.lists(labels, min_size=n, max_size=n))
    golds = draw(st.lists(labels, min_size=n, max_size=n))
    unsure = draw(st.lists(st.booleans(), min_size=n, max_size=n))
    return preds, golds, unsure


@given(case=scored())
def test_metrics_are_bounded(case):
    preds, golds, unsure = case
    m = score(preds, golds, unsure)
    for key in ("accuracy", "precision", "recall", "f1", "wrong_ticker_rate", "unsure_rate", "sure_coverage"):
        assert 0.0 <= m[key] <= 1.0, key
    for key in ("none_accuracy", "sure_accuracy"):
        assert m[key] is None or 0.0 <= m[key] <= 1.0
    assert m["f1"] <= max(m["precision"], m["recall"]) + 1e-4
    assert m["f1"] >= min(m["precision"], m["recall"]) - 1e-4 or m["f1"] == 0.0
    if preds:
        assert m["sure_coverage"] == pytest.approx(1 - m["unsure_rate"], abs=1e-3)
        # Sure-but-wrong answers are a subset of all wrong answers.
        sure_wrong = (1 - (m["sure_accuracy"] or 0)) * m["sure_coverage"] if m["sure_accuracy"] is not None else 0
        assert sure_wrong <= 1 - m["accuracy"] + 1e-3


@given(golds=st.lists(labels, min_size=1, max_size=40))
def test_perfect_predictions_score_one(golds):
    m = score(golds, golds, [False] * len(golds))
    assert m["accuracy"] == 1.0 and m["wrong_ticker_rate"] == 0.0
    assert m["sure_coverage"] == 1.0 and m["sure_accuracy"] == 1.0
    if any(g is not None for g in golds):
        assert m["precision"] == m["recall"] == m["f1"] == 1.0
    if any(g is None for g in golds):
        assert m["none_accuracy"] == 1.0


@given(golds=st.lists(labels, min_size=1, max_size=20))
def test_evaluate_agrees_with_score(golds):
    examples = [{"input": f"row {i}", "label": g or "NONE"} for i, g in enumerate(golds)]
    metrics, rows = evaluate(lambda ex: (None if ex["label"] == "NONE" else ex["label"], True), examples)
    assert metrics["f1"] == score(golds, golds)["f1"] and metrics["unsure_rate"] == 1.0
    assert metrics["sure_coverage"] == 0.0 and metrics["sure_accuracy"] is None
    assert all(r["correct"] for r in rows)


# ---------- member IDs ----------

member_names = st.text(string.ascii_letters + " .'-", min_size=1, max_size=40).filter(str.strip)
districts = st.one_of(st.none(), st.from_regex(r"[A-Z]{2}\d{2}", fullmatch=True))


@given(name=member_names, district=districts)
def test_member_id_is_stable_hex_and_ignores_case_and_spacing(name, district):
    mid = member_id_for(name, district)
    assert mid is not None and re.fullmatch(r"m_[0-9a-f]{64}", mid)
    assert mid == member_id_for(name, district)
    assert mid == member_id_for(f"  {name.upper()}  ", district.lower() if district else None)
    assert mid == member_id_for(" ".join(name.split()), district)


@given(a=member_names, b=member_names)
def test_different_members_get_different_ids(a, b):
    assume(" ".join(a.casefold().split()) != " ".join(b.casefold().split()))
    assert member_id_for(a, None) != member_id_for(b, None)


# ---------- snapshot paging ----------

prediction_rows = st.lists(
    st.fixed_dictionaries(
        {
            "member": st.sampled_from(["Synthetic A", "Synthetic B", "Synthetic C", None]),
            "state_district": st.sampled_from(["ZZ01", None]),
            "ticker": st.sampled_from(["AAPL", "msft", "NVDA", None]),
            "txn_type": st.sampled_from(["P", "S", "S (partial)", "E", None]),
            "trade_date": st.one_of(st.none(), st.dates().map(lambda d: d.isoformat())),
            "unsure": st.booleans(),
        }
    ),
    max_size=30,
)


def _snapshot(rows):
    return build_snapshot(rows, "p.jsonl", hashlib.sha256(json.dumps(rows).encode()).hexdigest())


@given(rows=prediction_rows, limit=st.integers(1, 7))
def test_member_pages_concatenate_to_the_full_list(rows, limit):
    snap = _snapshot(rows)
    for mid in snap.members:
        full = member_trade_page(snap, mid, ticker=None, kind=None, limit=500, offset=0)["trades"]
        pages, offset = [], 0
        while True:
            page = member_trade_page(snap, mid, ticker=None, kind=None, limit=limit, offset=offset)
            pages += page["trades"]
            assert page["total"] == len(full) and page["returned"] == len(page["trades"]) <= limit
            if not page["has_more"]:
                break
            offset += limit
        assert pages == full
        assert len({r["row_id"] for r in pages}) == len(pages)  # no row appears twice


@given(rows=prediction_rows, limit=st.integers(1, 5), sort=st.sampled_from(["name", "recent", "trades"]))
def test_directory_pages_concatenate_without_duplicates(rows, limit, sort):
    snap = _snapshot(rows)
    full = directory_page(snap, query="", limit=500, offset=0, sort=sort)["members"]
    pages = []
    for offset in range(0, len(full) + limit, limit):
        pages += directory_page(snap, query="", limit=limit, offset=offset, sort=sort)["members"]
    assert pages == full and len({m["id"] for m in pages}) == len(snap.members)


@given(rows=prediction_rows)
def test_every_row_is_indexed_once_and_row_ids_are_unique(rows):
    snap = _snapshot(rows)
    assert len(snap.rows) == len(rows) and len({r["row_id"] for r in snap.rows}) == len(rows)
    assert sum(len(v) for v in snap.by_member.values()) == sum(r["member"] is not None for r in rows)
    assert sum(len(v) for v in snap.by_ticker.values()) == sum(r["ticker"] is not None for r in rows)


# ---------- API never 500s on a path parameter ----------


@pytest.fixture(scope="module")
def api_client():
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("SKIP_STARTUP_LOAD", "1")
        api.state.__init__()
        api.state.status = "ok"
        with TestClient(api.app) as c:
            yield c
        api.state.__init__()


@settings(max_examples=100)
@given(ticker=st.text(st.characters(exclude_categories=["Cs"]), min_size=1, max_size=15))
def test_trades_endpoint_answers_any_ticker_without_a_500(api_client, ticker):
    """Arbitrary (URL-encoded) text as the ticker: a clear 422, an empty 200 or a 404, never a crash."""
    response = api_client.get("/trades/" + quote(ticker, safe=""))
    assert response.status_code in (200, 404, 422), response.text
    if response.status_code == 422:
        assert response.json()["detail"]
