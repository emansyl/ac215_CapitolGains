# CapitolGains Member Browsing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose complete recorded histories per disclosed member group without relying on company reports or model readiness.

**Architecture:** Build one immutable all-row snapshot with member and ticker indexes, publish atomically, and proxy validated pages through Express. Keep legacy prediction artifacts and ticker consumers compatible.

**Tech Stack:** Python 3.12+, FastAPI, standard-library dataclasses/hashlib/json; Express/native fetch; pytest and Node test runner.

**Spec:** `docs/frontend-member-streaming-design.md`, `docs/frontend-design-review.md`; master plan and shared contracts in this directory.

## Global Constraints

- Inherit the master plan's Global Constraints and exact shared contract. This is observed-filer browsing, not a current-member roster.
- All rows, including unmatched assets, remain available; no raw corpus or trained model is required for fixture tests.
- `predictions_version` remains source URI; `snapshot_version` is content digest; page consistency uses the latter.
- Own only member lane files from the master map. Do not edit server composition, package manifests, React, or chat modules.

## Review Focus

- Same-path changed JSONL: content version changes, stale pages fail with 409. M1/M2.
- SEC/model startup failure: valid predictions remain browsable. M2.
- Duplicate-looking transactions and unnamed rows: retain records, use unique row keys, avoid fictitious members. M1.
- Null IDs and missing extraction fields: preserved through proxy, never converted to false values. M3.
- Duplicate/hostile query parameters: rejected before making upstream calls. M3.

## Task M1: Pure immutable snapshot and identity

**Files:** create `src/trade-matcher/trade_matcher/member_index.py`, `tests/test_member_index.py`; use P0 fixtures.

**Interfaces:** implement `member_id_for`, `build_snapshot`, `directory_page`, `member_trade_page`, `ticker_trade_page` exactly as in shared contracts. `PredictionSnapshot` is immutable down to nested rows/indexes; public serialization produces copies.

- [ ] Add failing `test_member_index_retains_unmatched_and_duplicate_rows`, `test_ids_conservative_and_stable`, `test_input_and_output_cannot_mutate_snapshot`, and `test_snapshot_content_changes_at_same_uri`. Use assertions such as:

```python
assert len(snapshot.rows) == len(rows)
assert member_id_for("  Jane Doe ", "MA-01") == member_id_for("jane doe", "ma-01")
assert member_id_for("Jane Doe", None) != member_id_for("Jane Doe", "MA-01")
assert member_id_for(None, "MA-01") is None
assert len({r["row_id"] for r in all_serialized_rows}) == len(rows)
assert first.snapshot_version != replaced_same_uri.snapshot_version
```

- [ ] From `src/trade-matcher`, run `uv sync --frozen --extra api --group dev`, then `uv run --no-sync pytest -q tests/test_member_index.py`; expected import failure until module exists. No ML/OCR extras.
- [ ] Implement conservative ID normalization and duplicate occurrence IDs per contract; validate each JSON object at ingestion, retain original fields, normalize absent API fields to null without losing raw values. Build immutable indexes from private copies. Sort valid ISO dates descending and invalid/undated last. Directory latest date ignores invalid dates; raw date text remains source evidence. Avoid in-place mutation during queries.
- [ ] Add `test_filters_precede_pagination`, `test_partial_sales_and_unknown_types`, `test_directory_totals_cover_member_group`, `test_undated_and_equal_date_ties`, `test_ids_unchanged_by_prediction_outcome`. Assert `total=3,returned=1,has_more=True` for a limit-one filtered three-row result; assert rows past end are `[]` with correct total. Run the focused file; expected all pass with no network.
- [ ] Commit `feat: index member histories from complete prediction snapshots` with module/tests only. Request a fresh task review; fix material findings before M2.

## Task M2: Publish snapshots and serve consistent member/ticker pages

**Files:** modify `src/trade-matcher/trade_matcher/api.py`, existing `tests/test_api.py`; create `tests/test_members.py`. Do not change training, extraction, prediction artifacts or `days_to_disclose` computation.

**Interfaces:** add `state.snapshot`, `ready_snapshot()` and contract endpoints; keep matching status separate. `load_predictions(uri)` remains existing callable and accepts pointer/direct JSONL; on failure retain old complete snapshot. `/health` add `predictions_ready`, `snapshot_version` without removing existing fields.

- [ ] Add failing HTTP tests `test_unloaded_vs_loaded_empty`, `test_member_not_found_vs_filtered_empty`, `test_page_two_requires_version`, `test_version_checked_before_member_lookup`, `test_replaced_uri_conflicts`, `test_failed_reload_preserves_old_snapshot`, `test_browsing_independent_of_rule_and_model_failure`. Use existing `rules` fixture; explicitly inject failures in default RuleMatcher startup without performing an SEC request.

```python
assert client.get("/members").status_code == 503  # state.snapshot=None
assert client.get("/members?offset=50").status_code == 422
assert client.get(f"/members/{old_id}/trades?version={old_version}").status_code == 409
assert empty_loaded_client.get("/members").json()["total"] == 0
assert empty_loaded_client.get("/members").status_code == 200
```

- [ ] Run `uv run --no-sync pytest -q tests/test_members.py`; expect missing-route/state failures.
- [ ] Resolve source pointer, read actual JSONL once, hash bytes, validate complete file, then assign `state.snapshot` once. Load predictions before matcher initialization or in an independent guarded startup phase so matcher failure does not prevent snapshot publication. Capture one snapshot per request. Add member routes, validation, version conflicts and additive ticker paging/IDs. Keep legacy ticker startup shape and match endpoints compatible. Update existing API fixture assertions to inspect the captured snapshot rather than assign obsolete mutable ticker dictionaries.
- [ ] Add `test_ticker_and_member_rows_share_ids`, `test_unknown_member_plain_name_rows_survive`, `test_pointer_and_direct_file_load`, `test_malformed_reload_never_publishes_partial_indexes`, `test_old_captured_snapshot_consistent_after_swap`. Run `uv run --no-sync pytest -q tests/test_api.py tests/test_rules.py tests/test_member_index.py tests/test_members.py`; expected all pass, including original 50/500 ticker bounds and matching behavior.
- [ ] Commit `feat: serve paginated members independently of matcher readiness`; request review. Report any intentional legacy behavior adjustment to coordinator and update contracts before M3.

## Task M3: Same-origin member and ticker proxy

**Files:** create `src/frontend-app/server/member-proxy.cjs`, `tests/member-proxy.test.js`. Coordinator mounts exports later.

**Interfaces:** `createMemberProxy({baseUrl,authHeaders,fetchImpl,logger,timeoutMs=20000}) -> {router,tickerTrades}`. Reuse chat lane's shared `requestJson`/abort utilities from `server/upstream.cjs` once available, against the frozen interface; until then inject a test double. No circular import of server/chat.

- [ ] Add failing `proxy_forwards_validated_member_and_ticker_queries`, `proxy_rejects_duplicate_query_and_invalid_id`, `proxy_preserves_empty_and_conflict`, `proxy_returns_503_without_snapshot`, and `proxy_does_not_initialize_database`. Real ephemeral Express app, fake auth/fetch; assert encoded paths/query, Authorization remains upstream-only, `snapshot_version` and `member_id:null` survive serialization.
- [ ] Run `cd src/frontend-app && node --test tests/member-proxy.test.js`; expect missing factory.
- [ ] Construct URLs with URL/URLSearchParams, forward allowlisted scalar parameters, validate complete ticker/ID/pagination values, and reject unknown fields rather than turn them into upstream query injection. Preserve upstream 404/409/422/503, convert transport bad JSON/network to 502, timeout to 504, config absent to 503. Normalize safe error messages; never forward HTML error bodies/tokens. Handle `snapshot_version:null` legacy ticker body as unavailable. Bind response-close cancellation and release listeners/timers on completion.
- [ ] Add `proxy_aborts_upstream_on_disconnect`, `proxy_auth_and_body_read_timeout_are_bounded`, `proxy_malformed_body_is_502`, `proxy_version_is_opaque`. Run `node --test tests/member-proxy.test.js`; expected pass with local fake HTTP only. Coordinate shared utility integration with C1 and rerun both suites once.
- [ ] Commit `feat: proxy member and ticker pages through existing auth boundary`; provide coordinator exact export paths, test output, and any unresolved issue. No server.js mount or package changes in this lane.
