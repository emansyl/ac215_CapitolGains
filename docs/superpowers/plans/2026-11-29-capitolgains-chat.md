# CapitolGains Robust Streaming Answers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream grounded model output while preserving context, completion integrity, cache usefulness, and bounded resource use.

**Architecture:** Share one injected preparation/generation pipeline between JSON and SSE. Parse Ollama incrementally and await client backpressure; a complete model terminal frame is required before answer caching and success.

**Tech Stack:** Node 22 CommonJS, built-in fetch/AbortController/TextDecoder, Express/pg, node:test. No new runtime dependency or LLM-service rewrite.

**Spec:** frontend design, designer review, master plan, and frozen contracts companion in this directory.

## Global Constraints

- Inherit all master constraints and exact SSE fields/default limits from the shared contract; preserve JSON compatibility.
- Use the existing model `gemma3:1b`, deterministic prompt/hash, facts, numbered passages, and 500-character question cap.
- Client disconnect and timeout stop upstream work; do not claim AbortSignal cancels pg queries. Bound those with supported statement/query timeouts.
- Cache failures are optional; partial/empty/error generation never becomes a complete cached answer.
- Own chat lane modules/tests only. Submit small required changes to reports/runtime helpers as coordinator integration patches, avoiding shared-file races.

## Review Focus

- Partial UTF-8 and split format markers must not corrupt the authoritative final answer. C2.
- A final frame may carry both text and `done:true`; do not drop the final words. C2.
- Normal POST request completion must not cancel an open response; actual disconnect must cancel it. C2.
- Cache storage failure cannot discard a successful answer. C1.
- A capped zero-sales subset does not prove no sales exist in the corpus. C1.

## Task C1: Share bounded preparation, scope, cache and JSON answer behavior

**Files:** create `server/chat.cjs`, `server/upstream.cjs`, `server/answer-cache.cjs`, `tests/chat.test.js`, `tests/upstream.test.js`; coordinator owns minor `reports.cjs`/`runtime.cjs` adapter edits.

**Interfaces:** implement factories from shared contract. Additional exports in `upstream.cjs`: `requestJson(url,{fetchImpl,authHeaders,signal,timeoutMs,...fetchOptions})->Promise<object>`, `withDeadline(parentSignal,timeoutMs)->{signal,dispose}`, `bindResponseAbort(res,parentSignal)->{signal,dispose}`. Timers bound authentication plus response body, not just header fetch. Reject non-OK HTTP responses with typed safe errors. Auth helper itself accepts signal and enforces metadata shape/status. Return only plain validated JSON to consumers.

- [ ] Add failing `invalid_input_never_touches_dependencies`, `scope_supported_alias_boundaries`, `recognized_unsupported_never_falls_back`, `no_evidence_skips_model_and_cache`, `facts_only_is_valid_evidence`. Assert query object/array/null is rejected; “Appleton” is not Apple; lowercase `msft` works; `$TSLA` or Apple/Tesla comparison fails with 422 rather than use active AAPL; ordinary capitalized prose is not a ticker. Assert no-sources service errors retain context and `retryable:false`.
- [ ] Run `node --test tests/chat.test.js tests/upstream.test.js`; expect missing factories.
- [ ] Implement service preparation, bounded scope resolver and optional cache. Lazy cache schema initialization is shared per runtime; initialization failure can retry next request. Preserve old JSON success/degraded shapes. Use optional `generate(prompt,{signal,onDelta})` seam for independently testable C1; bounded legacy buffered generation can remain the default until C2 replaces it with streaming. Do not create a second hash namespace or prompt format unnecessarily.
- [ ] Add failing then passing `cache_read_failure_still_generates`, `cache_write_failure_preserves_complete_answer`, `cache_hit_never_calls_model`, `timeout_covers_auth_and_stalled_body`, `parent_abort_is_not_optional_trade_fallback`, `statement_timeout_not_claimed_http_cancel`. Ask coordinator to adapt retrieval HTTP checks and DB timeouts while preserving helper behavior. Keep successful retrieved passages if only generation fails.
- [ ] Correct touched summary helpers through coordinator: tests `truncated_summary_qualifies_counts_and_totals`, `truncated_zero_sales_not_global_absence`, `largest_unknown_member_and_dates_safe`, `exchange_counts_visible`. Both prompt facts and display say “Summary covers the newest N returned records out of C matched records” when capped; include unknown counts and company-wide/member/date scope caveat. Existing whole-snapshot wording allowed only when returned >= count and snapshot present. Run helper+new suites; commit `fix: bound answer preparation and preserve useful degraded results`; review before C2.

## Task C2: Incremental Ollama parser and SSE transport

**Files:** create `server/ollama-stream.cjs`, `tests/chat-stream.test.js`, `tests/chat-routes.test.js`; extend `server/chat.cjs`. No server mount edits.

**Interfaces:** `readOllama(body,{signal,maxLineBytes,maxOutputBytes,onDelta})->Promise<string>` in `ollama-stream.cjs`; `createChatHandlers` returns JSON and stream Express handlers. `onDelta` is awaited. `service.answer` returns normalized authoritative text. Limits/events exactly as companion contract.

- [ ] Add failing parser tests that split a complete NDJSON byte array at every possible byte boundary, including an emoji, CRLF, multiple lines/chunk, no final newline, and terminal-frame content. Assert final answer equals unsplit input. Add malformed JSON, `{error}`, invalid `message.content`, oversized line/output, empty output, and EOF without done tests.

```js
assert.equal(await decode(splitAtEveryByte("café 😀")), "café 😀");
assert.equal(resultWithFinalFrameText, "first last");
assert.equal(cacheWritesAfterPrematureEOF, 0);
assert.deepEqual(terminalEventNames, ["error"]);
```

- [ ] Run `node --test tests/chat-stream.test.js`; expect missing parser; implement incremental TextDecoder/remainder handling, UTF-8 byte bounds, final decoder flush, terminal detection and reader cleanup. Collect raw deltas, normalize full answer once; final done answer replaces partial display.
- [ ] Write failing route tests over a real ephemeral HTTP server: `context_before_first_model_token`, `documented_event_order_and_json_parity`, `cached_one_delta_then_done`, `invalid_input_remains_http_json`, `partial_model_failure_one_terminal_error`, `normal_request_close_does_not_abort`. Expose test barriers/promises for progress instead of arbitrary sleeps.
- [ ] Implement SSE headers/flush, 10s heartbeats, abort-aware response-write/drain, response-close cleanup and 120s parent deadline. Use `stream:true,num_predict:512` upstream; read idle timeout bounds stalled bodies. Send context before waiting for generation. No evidence sends terminal no_sources; no duplicate terminal writes; errors after headers are SSE, not a second JSON response. JSON handler consumes same service and returns existing completed/degraded fields.
- [ ] Add real-socket `disconnect_aborts_upstream_and_clears_heartbeat`, `slow_reader_backpressure_remains_bounded`, `deadline_aborts_stalled_headers_and_body`; injectable tiny limits make tests fast. Assert no late cache write, unhandled rejection, timer/listener leak, or process exit. Run `node --test tests/chat.test.js tests/upstream.test.js tests/chat-stream.test.js tests/chat-routes.test.js`; expected all pass. Commit `feat: stream grounded answers with cancellation and completion checks`; review and hand coordinator exports/verification results.

No generation is automatically retried. The model may take time before its first token: progress, facts and sources provide useful feedback without pretending prefill became faster. Single-instance concurrency is limited by existing deployment settings; distributed rate limiting and conversation memory are deferred.
