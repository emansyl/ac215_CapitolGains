"""Hypothesis property tests: invariants that must hold for every input, not just the hand-picked examples."""

import re
from datetime import date
from itertools import pairwise

import pytest
from hypothesis import assume, event, given, settings
from hypothesis import strategies as st

import report_data
from preprocess import ITEM_ORDER, ITEM_TITLES, ITEMS_TO_EMBED, MIN_SECTION_WORDS, WORDS_PER_CHUNK, chunk, sections

pytestmark = pytest.mark.property

# ---------------------------------------------------------------- chunking

text_with_odd_whitespace = st.text(
    alphabet=st.one_of(st.characters(codec="utf-8"), st.sampled_from(" \n\t\x00")), max_size=2000
)


@given(text_with_odd_whitespace)
def test_chunk_keeps_every_word_in_order(text):
    assert " ".join(chunk(text)).split() == text.replace("\x00", " ").split()


@given(text_with_odd_whitespace)
def test_chunk_sizes_are_bounded_and_only_the_last_is_short(text):
    sizes = [len(piece.split()) for piece in chunk(text)]
    assert all(1 <= size <= WORDS_PER_CHUNK for size in sizes)
    assert all(size == WORDS_PER_CHUNK for size in sizes[:-1])
    assert all("\x00" not in piece for piece in chunk(text))


@given(text_with_odd_whitespace)
def test_chunk_is_idempotent(text):
    pieces = chunk(text)
    assert chunk(" ".join(pieces)) == pieces
    assert all(chunk(piece) == [piece] for piece in pieces)


# ---------------------------------------------------------------- 10-K section splitting

TITLES = {
    "1": "Business",
    "1A": "Risk Factors",
    "1B": "Unresolved Staff Comments",
    "1C": "Cybersecurity",
    "2": "Properties",
    "3": "Legal Proceedings",
    "4": "Mine Safety Disclosures",
    "5": "Market for Common Equity",
    "6": "[Reserved]",
    "7": "Management’s Discussion and Analysis",
    "7A": "Quantitative and Qualitative Disclosures",
    "8": "Financial Statements",
    "9": "Changes in Accountants",
    "9A": "Controls and Procedures",
    "9B": "Other Information",
    "9C": "Disclosure Regarding Foreign Jurisdictions",
    "10": "Directors and Officers",
}
BODY_WORDS = st.sampled_from(["revenue", "widgets", "demand", "supply", "growth", "cash", "products", "customers"])


@st.composite
def ten_k(draw):
    """A 10-K whose structure we know: some items in filing order with bodies of random length, an optional table
    of contents up front, and optional cross-references inside bodies. Returns (text, expected sections)."""
    common = draw(st.sets(st.sampled_from([*ITEMS_TO_EMBED, "1B", "7A", "8"])))  # the items we embed, and neighbours
    items = sorted(common | draw(st.sets(st.sampled_from([i for i, _ in ITEM_TITLES]), min_size=1)), key=ITEM_ORDER.get)
    case = draw(st.sampled_from([str.title, str.upper]))
    parts, bodies = [], []
    if draw(st.booleans()):
        parts.append(" ".join(f"{case('item')} {i}. {TITLES[i]}" for i in items))
    for item in items:
        vocab = draw(st.lists(BODY_WORDS, min_size=1, max_size=5))
        words = [vocab[i % len(vocab)] for i in range(draw(st.integers(0, 2 * MIN_SECTION_WORDS)))]
        if len(words) >= 20 and draw(st.booleans()):  # well past the heading, as in a real filing
            ref = draw(st.sampled_from(ITEMS_TO_EMBED))
            words.insert(len(words) // 2, f"see Item {ref}. {TITLES[ref]} on pages 9-31 for more")
        heading = f"{case('item')} {item}. {TITLES[item]}"
        bodies.append((item, heading, " ".join(words)))
    text = " ".join(parts)
    positions = []
    for item, heading, body in bodies:
        text += " " if text else ""
        positions.append((item, len(text)))
        text += f"{heading} {body}".rstrip()
    expected = {}
    for (item, start), (_, end) in pairwise(positions):  # the next heading is a later item: items are in order
        section = text[start:end]
        if item in ITEMS_TO_EMBED and len(section.split()) >= MIN_SECTION_WORDS:
            expected[item] = section
    return text, expected


@settings(max_examples=200)
@given(ten_k())
def test_sections_finds_exactly_the_real_items(doc):
    text, expected = doc
    event(f"{len(expected)} sections long enough to embed")
    assert sections(text) == expected


@given(st.text(max_size=3000))
def test_sections_output_is_well_formed_for_any_text(text):
    found = sections(text)
    assert list(found) == [item for item in ITEMS_TO_EMBED if item in found]
    for item, section in found.items():
        assert section in text
        assert len(section.split()) >= MIN_SECTION_WORDS
        assert re.match(rf"(?i)item\s*{item}\s*[.:]", section)


# ---------------------------------------------------------------- year-over-year flags

money = st.floats(min_value=-1e13, max_value=1e13, allow_nan=False, allow_infinity=False)
positive = st.floats(min_value=1.0, max_value=1e13, allow_nan=False)


def revenue_flags(old, new):
    series = {
        "revenue": [
            {"fy": "FY2024", "end": "2024-12-31", "value": old},
            {"fy": "FY2025", "end": "2025-12-31", "value": new},
        ]
    }
    return report_data.yoy_flags(series, {"revenue": "Revenue"})


@given(positive, st.floats(min_value=0, max_value=10))
def test_growth_is_never_flagged(old, growth):
    assert revenue_flags(old, old * (1 + growth)) == []


@given(positive, money, money)
def test_flagging_is_monotone_in_the_new_value(old, a, b):
    """If a value is flagged, every lower value is flagged too."""
    low, high = sorted((a, b))
    if revenue_flags(old, high):
        assert revenue_flags(old, low)


@given(positive, st.floats(min_value=0.021, max_value=1.0))
def test_declines_past_the_threshold_are_flagged(old, drop):
    assert len(revenue_flags(old, old * (1 - drop))) == 1


@given(positive, st.floats(min_value=1.0001, max_value=100))
def test_a_turn_to_a_loss_is_called_negative(old, factor):
    [flag] = revenue_flags(old, old * (1 - factor))
    assert "turned negative" in flag


@given(st.floats(min_value=-100, max_value=100), st.floats(min_value=-100, max_value=100))
def test_margin_flag_fires_exactly_at_two_points(old, new):
    series = {
        "net_margin": [{"fy": "FY2024", "end": "2024", "value": old}, {"fy": "FY2025", "end": "2025", "value": new}]
    }
    flagged = bool(report_data.yoy_flags(series, {"net_margin": "Net margin"}))
    assert flagged == (old - new >= report_data.MARGIN_FLAG)


@given(st.lists(money, min_size=2, max_size=6))
def test_flags_are_newest_first(values):
    series = [{"fy": f"FY{2020 + i}", "end": f"{2020 + i}-12-31", "value": v} for i, v in enumerate(values)]
    flags = report_data.yoy_flags({"revenue": series}, {"revenue": "Revenue"})
    years = [int(re.search(r"FY(\d{4})", f).group(1)) for f in flags]
    assert years == sorted(years, reverse=True)


@given(positive, money)
def test_pct_change_matches_its_definition(old, new):
    assert report_data.pct_change(old, new) == pytest.approx((new - old) / old)


@given(st.floats(max_value=0, allow_nan=False), money)
def test_pct_change_from_a_loss_is_undefined(old, new):
    assert report_data.pct_change(old, new) is None


# ---------------------------------------------------------------- report numbers and PTR parsing


def parse_usd(text):
    m = re.fullmatch(r"(-?)\$([\d,.]+)([TBM]?)", text)
    assert m, text
    scale = {"T": 1e12, "B": 1e9, "M": 1e6, "": 1}[m.group(3)]
    return (-1 if m.group(1) else 1) * float(m.group(2).replace(",", "")) * scale


@given(money)
def test_fmt_usd_reads_back_within_rounding(value):
    assert parse_usd(report_data.fmt_usd(value)) == pytest.approx(value, rel=0.05, abs=0.006)


@given(st.lists(st.tuples(positive, money), min_size=1, max_size=5))
def test_margin_is_net_income_over_revenue(pairs):
    revenue = [{"fy": f"FY{2020 + i}", "end": str(2020 + i), "value": r} for i, (r, _) in enumerate(pairs)]
    income = [{"fy": f"FY{2020 + i}", "end": str(2020 + i), "value": n} for i, (_, n) in enumerate(pairs)]
    margins = report_data.margin_series(revenue, income)
    assert [m["value"] for m in margins] == pytest.approx([100 * n / r for r, n in pairs], rel=1e-12, abs=0.051)


dollars = st.integers(min_value=1, max_value=10**9)


@st.composite
def amount_text(draw):
    """An amount range as a PDF might lay it out: extra spaces and line breaks around the dash and inside numbers."""
    space = st.sampled_from([" ", "  ", "\n", " \n "])
    if draw(st.booleans()):
        low, high = sorted((draw(dollars), draw(dollars)))
        return f"${low:,}{draw(space)}-{draw(space)}${high:,}", (low, high)
    over = draw(dollars)
    return f"Over{draw(space)}${over:,}", (over, None)


@given(amount_text())
def test_amounts_normalize_to_one_spelling_and_parse_back(case):
    raw, bounds = case
    normalized = report_data.normalize_amount(" ".join(raw.split()))
    assert normalized == report_data.normalize_amount(normalized)  # idempotent
    assert report_data.amount_bounds(normalized) == bounds


trade_row = st.fixed_dictionaries(
    {
        "ticker": st.from_regex(r"[A-Z][A-Z.]{0,5}", fullmatch=True),
        "kind": st.sampled_from(list(report_data.TRADE_TYPES)),
        "traded": st.dates(min_value=date(2012, 1, 1)),
        "amount": amount_text(),
        "asset": st.text(alphabet="abcdefghij klmnop-", max_size=30),
    }
)


@given(st.lists(trade_row, max_size=6), st.sampled_from([" ", "\n"]))
def test_parse_trades_reads_back_every_generated_row(rows, sep):
    text = sep.join(
        f"{r['asset']} ({r['ticker']}){sep}[ST]{sep}{r['kind']} {r['traded']:%m/%d/%Y} {r['traded']:%m/%d/%Y} {r['amount'][0]}"
        for r in rows
    )
    tickers = {r["ticker"] for r in rows}
    parsed = report_data.parse_trades(text, tickers)
    assert [(t["ticker"], t["type"], t["trade_date"]) for t in parsed] == [
        (r["ticker"], report_data.TRADE_TYPES[r["kind"]], f"{r['traded']:%m/%d/%Y}") for r in rows
    ]
    assert [report_data.amount_bounds(t["amount"]) for t in parsed] == [r["amount"][1] for r in rows]


@given(st.dates(), st.dates())
def test_build_trades_never_keeps_a_trade_after_its_filing(traded, filed):
    assume(traded.year >= 1000 and filed.year >= 1000)
    text = f"Acme (ACME) [ST] P {traded:%m/%d/%Y} {traded:%m/%d/%Y} $1,001 - $15,000"
    trades = report_data.build_trades([(text, {"filing_date": f"{filed:%m/%d/%Y}"})], {"ACME"})
    if traded <= filed:
        [trade] = trades
        assert trade["days_to_disclose"] == (filed - traded).days >= 0
        assert report_data.trade_problems(trade) == []
    else:
        assert trades == []
