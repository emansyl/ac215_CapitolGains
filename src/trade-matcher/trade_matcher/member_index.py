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
    members, by_member, by_ticker, frozen = {}, {}, {}, []
    occurrences = Counter()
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
    indexes = [
        MappingProxyType({k: tuple(sorted(v, key=order)) for k, v in index.items()}) for index in (by_member, by_ticker)
    ]
    return PredictionSnapshot(
        tuple(frozen),
        MappingProxyType(members),
        *indexes,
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


def directory_page(snapshot, *, query, limit, offset):
    members = []
    for mid, member in snapshot.members.items():
        if _normal(query) not in _normal(member["name"]):
            continue
        rows = snapshot.by_member[mid]
        latest = next((r["trade_date"] for r in rows if _date(r["trade_date"])), None)
        members.append({**member, "trade_count": len(rows), "latest_trade_date": latest})
    members.sort(key=lambda m: (_normal(m["name"]), _normal(m["state_district"]), m["id"]))
    return _page(snapshot, members, limit, offset, "members")


def member_trade_page(snapshot, member_id, *, ticker, kind, limit, offset):
    kinds = {"P": "buy", "S": "sell", "S (partial)": "sell", "E": "exchange"}
    rows = [
        r
        for r in snapshot.by_member[member_id]
        if (ticker is None or _ticker_key(r["ticker"]) == ticker) and (kind is None or kinds.get(r["txn_type"]) == kind)
    ]
    return {"member": _copy(snapshot.members[member_id]), **_page(snapshot, rows, limit, offset, "trades")}


def ticker_trade_page(snapshot, ticker, *, include_unsure, limit, offset):
    rows = [r for r in snapshot.by_ticker.get(ticker, ()) if include_unsure or not r["unsure"]]
    return {"ticker": ticker, "count": len(rows), **_page(snapshot, rows, limit, offset, "trades")}
