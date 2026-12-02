"""Hypothesis property tests for the pieces whose behavior must hold for every input: hashing and the snapshot ID
(the data version every other service logs), ticker detection, 10-K selection, and the SEC HTML cleanup."""

import hashlib
import string
import xml.etree.ElementTree as ET
from datetime import datetime

import pytest
from hypothesis import given
from hypothesis import strategies as st

from pull_data import COMPANIES, clean_sec_html, filing_datetime, find_tickers, latest_10ks, sha256, snapshot_id

pytestmark = pytest.mark.property

hex64 = st.text(alphabet="0123456789abcdef", min_size=64, max_size=64)
entry = st.fixed_dictionaries(
    {"path": st.text(min_size=1, max_size=40).filter(lambda p: "\n" not in p), "sha256": hex64}
)
manifests = st.lists(entry, max_size=20, unique_by=lambda e: e["path"])


@given(st.binary())
def test_sha256_of_text_and_bytes_agree(data):
    assert sha256(data) == hashlib.sha256(data).hexdigest()
    text = data.decode("latin-1")
    assert sha256(text) == hashlib.sha256(text.encode()).hexdigest()


@given(manifests, st.randoms())
def test_snapshot_id_is_deterministic_and_ignores_order(entries, rnd):
    shuffled = list(entries)
    rnd.shuffle(shuffled)
    assert snapshot_id(entries) == snapshot_id(shuffled) == snapshot_id([dict(e) for e in entries])
    assert len(snapshot_id(entries)) == 12 and set(snapshot_id(entries)) <= set(string.hexdigits.lower())


@given(manifests.filter(bool), st.data())
def test_snapshot_id_changes_when_any_file_changes(entries, data):
    i = data.draw(st.integers(0, len(entries) - 1))
    new_hash = data.draw(hex64.filter(lambda h: h != entries[i]["sha256"]))
    changed = [dict(e) for e in entries]
    changed[i]["sha256"] = new_hash
    assert snapshot_id(changed) != snapshot_id(entries)


@given(manifests, entry)
def test_snapshot_id_changes_when_a_file_is_added_or_renamed(entries, extra):
    if all(extra["path"] != e["path"] for e in entries):
        assert snapshot_id([*entries, extra]) != snapshot_id(entries)
    if entries:
        renamed = [{**entries[0], "path": entries[0]["path"] + "x"}, *entries[1:]]
        assert snapshot_id(renamed) != snapshot_id(entries)


@given(manifests)
def test_snapshot_id_depends_only_on_path_and_hash(entries):
    decorated = [{**e, "pulled_at": "2026-01-01T00:00:00", "bytes": 1} for e in entries]
    assert snapshot_id(decorated) == snapshot_id(entries)


noise = st.text(alphabet=string.ascii_letters + string.digits + " .-[]\n", max_size=60)


@given(st.lists(st.tuples(noise, st.sampled_from([*COMPANIES, "TSLA", "MSTR", "BRK.B"])), max_size=10), noise)
def test_find_tickers_finds_exactly_our_parenthesized_tickers(pieces, tail):
    text = "".join(f"{before} ({ticker})" for before, ticker in pieces) + tail
    assert find_tickers(text) == sorted({t for _, t in pieces if t in COMPANIES})


@given(noise)
def test_find_tickers_ignores_bare_tickers(text):
    assert find_tickers(text + " " + " ".join(COMPANIES)) == find_tickers(text)


filings = st.lists(
    st.fixed_dictionaries({"form": st.sampled_from(["10-K", "10-K/A", "10-Q", "8-K"]), "id": st.integers()})
)


@given(filings, st.integers(0, 8))
def test_latest_10ks_is_an_ordered_prefix_of_the_originals(filings, n):
    originals = [f for f in filings if f["form"] == "10-K"]
    picked = latest_10ks(filings, n)
    assert picked == originals[:n]
    assert len(picked) == min(n, len(originals))


html = st.text(alphabet=string.ascii_letters + '<>/=" .', max_size=200)
script_path = st.from_regex(r"/[A-Za-z0-9/_\-]{1,30}", fullmatch=True)


@given(html, script_path)
def test_clean_sec_html_removes_only_the_injected_script(body, path):
    page = f"{body}</body>"
    injected = f'{body}<script type="text/javascript"  src="{path}"></script></body>'
    assert clean_sec_html(injected) == clean_sec_html(page)
    assert clean_sec_html(clean_sec_html(injected)) == clean_sec_html(injected)  # idempotent


@given(html)
def test_clean_sec_html_leaves_pages_without_the_script_alone(body):
    if "<script" not in body:
        assert clean_sec_html(body) == body


@given(st.lists(st.one_of(st.none(), st.dates(min_value=datetime(1900, 1, 1).date())), max_size=10))
def test_ptr_rows_sort_newest_first_and_undated_rows_last(dates):
    members = []
    for d in dates:
        m = ET.Element("Member")
        if d is not None:
            ET.SubElement(m, "FilingDate").text = f"{d.month}/{d.day}/{d.year}"
        members.append(m)
    ordered = sorted(members, key=filing_datetime, reverse=True)
    keys = [filing_datetime(m) for m in ordered]
    assert keys == sorted(keys, reverse=True)
    assert sum(k == datetime.min for k in keys) == dates.count(None)
