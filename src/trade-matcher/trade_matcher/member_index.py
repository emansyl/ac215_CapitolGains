"""Immutable disclosure-group indexes. IDs describe source evidence, never a roster."""

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from types import MappingProxyType


def _normal(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split()) if isinstance(value, str) else ""


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _hash(value):
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def member_id_for(name: str | None, district: str | None) -> str | None:
    name = _normal(name)
    return "m_" + _hash(["v1", name, _normal(district) or None]) if name else None


def _freeze(value):
    if isinstance(value, dict):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, list):
        return tuple(_freeze(v) for v in value)
    return value


def _copy(value):
    if isinstance(value, Mapping):
        return {k: _copy(v) for k, v in value.items()}
    if isinstance(value, tuple):
        return [_copy(v) for v in value]
    return value


def _date(value):
    if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        try:
            return date.fromisoformat(value).toordinal()
        except ValueError:
            pass
    return 0


@dataclass(frozen=True)
class PredictionSnapshot:
    rows: tuple
    members: Mapping
    by_member: Mapping
    by_ticker: Mapping
    predictions_version: str
    snapshot_version: str


_EXCLUDED = {"ticker", "unsure", "method", "model_version", "confidence", "days_to_disclose", "row_id", "member_id"}
_NULL_FIELDS = (
    "ticker",
    "member",
    "state_district",
    "txn_type",
    "trade_date",
    "notification_date",
    "amount_range",
    "owner",
    "filing_url",
    "asset_text",
    "unsure",
    "ocr",
)


def build_snapshot(rows: list[dict], source_uri: str, content_digest: str) -> PredictionSnapshot:
    members: dict = {}
    by_member: dict[str, list] = {}
    by_ticker: dict[str, list] = {}
    frozen: list = []
    occurrences: Counter[str] = Counter()
    for original in rows:
        if not isinstance(original, dict):
            raise TypeError("prediction row must be an object")
        # Round trip validates JSON and detaches all caller-owned nested values.
        row = json.loads(_canonical(original))
        source = {k: v for k, v in row.items() if k not in _EXCLUDED}
        key = _canonical(source)
        ordinal = occurrences[key]
        occurrences[key] += 1
        row["row_id"] = "r_" + _hash([source, ordinal])
        mid = row["member_id"] = member_id_for(row.get("member"), row.get("state_district"))
        for field in _NULL_FIELDS:
            row.setdefault(field, None)
        item = _freeze(row)
        frozen.append(item)
        if mid:
            members.setdefault(
                mid, _freeze({"id": mid, "name": row["member"], "state_district": row["state_district"]})
            )
            by_member.setdefault(mid, []).append(item)
        if _ticker_key(row["ticker"]):
            by_ticker.setdefault(_ticker_key(row["ticker"]), []).append(item)
    order = lambda r: (-_date(r["trade_date"]), r["row_id"])
    member_index, ticker_index = (
        MappingProxyType({k: tuple(sorted(v, key=order)) for k, v in index.items()}) for index in (by_member, by_ticker)
    )
    return PredictionSnapshot(
        tuple(frozen),
        MappingProxyType(members),
        member_index,
        ticker_index,
        source_uri,
        "sha256:" + content_digest.removeprefix("sha256:"),
    )


def _ticker_key(value):
    """Index/filter key only; the row keeps its source ticker unchanged."""
    return value.strip().upper() if isinstance(value, str) and value.strip() else None


def _page(snapshot, rows, limit, offset, key):
    selected = rows[offset : offset + limit]
    return {
        key: [_copy(r) for r in selected],
        "total": len(rows),
        "returned": len(selected),
        "has_more": offset + len(selected) < len(rows),
        "limit": limit,
        "offset": offset,
        "predictions_version": snapshot.predictions_version,
        "snapshot_version": snapshot.snapshot_version,
    }


_KINDS = {"P": "buy", "S": "sell", "S (partial)": "sell", "E": "exchange"}
KIND_KEYS = ("buy", "sell", "exchange", "unclear")


def kind_of(txn_type):
    """buy/sell/exchange, or "unclear" when the type was not reliably extracted."""
    return _KINDS.get(txn_type, "unclear")


def _kind_counts(rows):
    counts = Counter(kind_of(r["txn_type"]) for r in rows)
    return {f"{k}_count": counts.get(k, 0) for k in KIND_KEYS}


DIRECTORY_SORTS = ("name", "recent", "trades")


def directory_page(snapshot, *, query, limit, offset, sort="name"):
    members = []
    for mid, member in snapshot.members.items():
        if _normal(query) not in _normal(member["name"]):
            continue
        rows = snapshot.by_member[mid]
        latest = next((r["trade_date"] for r in rows if _date(r["trade_date"])), None)
        members.append({**member, "trade_count": len(rows), "latest_trade_date": latest, **_kind_counts(rows)})
    members.sort(key=lambda m: (_normal(m["name"]), _normal(m["state_district"]), m["id"]))
    # Stable secondary sorts keep the name order as the tie-breaker.
    if sort == "recent":
        members.sort(key=lambda m: -_date(m["latest_trade_date"]))
    elif sort == "trades":
        members.sort(key=lambda m: -m["trade_count"])
    return _page(snapshot, members, limit, offset, "members")


def _month_keys(today, months):
    y, m = today.year, today.month
    keys = []
    for _ in range(months):
        keys.append(f"{y:04d}-{m:02d}")
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    return keys[::-1]


def activity_summary(snapshot, rows, *, today, months=24, recent=25, top=10):
    """Counts by buy/sell/exchange/unclear. Dates outside [window start, today] are excluded from the
    monthly chart and the recent feed (the source contains OCR misreads such as year 1268 or future dates)."""
    keys = _month_keys(today, months)
    start, end = date.fromisoformat(keys[0] + "-01").toordinal(), today.toordinal()
    monthly = {k: dict.fromkeys(KIND_KEYS, 0) for k in keys}
    totals: Counter[str] = Counter()
    tickers: dict[str, dict] = {}
    dated = []
    for r in rows:
        kind = kind_of(r["txn_type"])
        totals[kind] += 1
        day = _date(r["trade_date"])
        in_window = start <= day <= end
        if in_window:
            monthly[r["trade_date"][:7]][kind] += 1
        if 0 < day <= end:
            dated.append(r)
        key = _ticker_key(r["ticker"])
        if key:
            t = tickers.setdefault(
                key, {"ticker": key, "asset": r["asset_text"], **dict.fromkeys(KIND_KEYS, 0), "total": 0}
            )
            t[kind] += 1
            t["total"] += 1
    dated.sort(key=lambda r: (-_date(r["trade_date"]), r["row_id"]))
    member_ids = {r["member_id"] for r in rows if r["member_id"]}
    return {
        "totals": {"trades": len(rows), "members": len(member_ids), **{k: totals.get(k, 0) for k in KIND_KEYS}},
        "window": {"from": keys[0], "to": keys[-1], "today": today.isoformat()},
        "monthly": [{"month": k, **monthly[k]} for k in keys],
        "top_tickers": sorted(tickers.values(), key=lambda t: (-t["total"], t["ticker"]))[:top],
        "recent": [{**_copy(r), "kind": kind_of(r["txn_type"])} for r in dated[:recent]],
        "undated": sum(1 for r in rows if not _date(r["trade_date"])),
        "predictions_version": snapshot.predictions_version,
        "snapshot_version": snapshot.snapshot_version,
    }


def member_trade_page(snapshot, member_id, *, ticker, kind, limit, offset):
    rows = [
        r
        for r in snapshot.by_member[member_id]
        if (ticker is None or _ticker_key(r["ticker"]) == ticker) and (kind is None or kind_of(r["txn_type"]) == kind)
    ]
    return {"member": _copy(snapshot.members[member_id]), **_page(snapshot, rows, limit, offset, "trades")}


def ticker_trade_page(snapshot, ticker, *, include_unsure, limit, offset, kind=None):
    rows = [
        r
        for r in snapshot.by_ticker.get(ticker, ())
        if (include_unsure or not r["unsure"]) and (kind is None or kind_of(r["txn_type"]) == kind)
    ]
    return {"ticker": ticker, "count": len(rows), **_page(snapshot, rows, limit, offset, "trades")}
