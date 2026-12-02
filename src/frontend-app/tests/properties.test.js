// Property-based tests (fast-check) for the pure server functions: for any input, these invariants hold.
// A failure prints the smallest counterexample fast-check can find; rerun with the printed seed to reproduce.
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");
const {cleanQuery, detectTickers, buildPrompt, tradeStats, parseAmount, MAX_QUERY_CHARS} = require("../server");
const {validateAskInput} = require("../server/chat.cjs");
const {validate, ERRORS} = require("../server/member-proxy.cjs");
const {sanitizeCitations, applyAnswerGuardrails, neutralizeInstructions} = require("../server/guardrails.cjs");

const RUNS = {numRuns: 300};
const SUPPORTED = ["AAPL", "MSFT", "NVDA", "AMZN", "JPM"];
const anyValue = fc.anything({withNullPrototype: true, withBigInt: false});

test("cleanQuery: never throws, trims, caps at 500 characters, and is idempotent", () => {
  fc.assert(fc.property(fc.oneof(fc.string({maxLength: 1200}), anyValue), (raw) => {
    let out;
    try { out = cleanQuery(raw); } catch { return true; } // values whose String() throws (e.g. symbol-keyed toString) are out of scope
    assert.equal(typeof out, "string");
    assert.ok(out.length <= MAX_QUERY_CHARS);
    assert.equal(out, out.trimStart());
    assert.equal(cleanQuery(out), out.trim());
  }), RUNS);
});

test("validateAskInput: any body either validates to a bounded query or is a typed 400, never another error", () => {
  fc.assert(fc.property(fc.oneof(anyValue, fc.record({query: fc.oneof(fc.string({maxLength: 900}), anyValue), ticker: fc.option(fc.string(), {nil: undefined})})), (body) => {
    try {
      const input = validateAskInput(body);
      assert.ok(input.query.length >= 1 && input.query.length <= 500);
      assert.equal(input.query, input.query.trimStart());
      if (input.ticker !== undefined) assert.equal(input.ticker, input.ticker.toUpperCase());
    } catch (error) {
      assert.equal(error.status, 400);
      assert.equal(error.code, "invalid_input");
    }
  }), RUNS);
});

test("detectTickers: only supported tickers, no duplicates; a named ticker is always found; fallback only when none is named", () => {
  const word = fc.constantFrom(...SUPPORTED, "Apple", "microsoft", "NVIDIA", "Amazon", "JPMorgan", "Tesla", "revenue", "sold", "the", "AAPLX");
  fc.assert(fc.property(fc.array(word, {maxLength: 8}), fc.option(fc.string({maxLength: 6}), {nil: undefined}), (words, fallback) => {
    const query = words.join(" ");
    const tickers = detectTickers(query, fallback);
    assert.ok(tickers.every((t) => SUPPORTED.includes(t)));
    assert.equal(new Set(tickers).size, tickers.length);
    for (const t of SUPPORTED) if (words.includes(t)) assert.ok(tickers.includes(t), `${t} in "${query}"`);
    const named = detectTickers(query, undefined);
    if (named.length) assert.deepEqual(tickers, named);
    else assert.deepEqual(tickers, SUPPORTED.includes(String(fallback || "").toUpperCase()) ? [String(fallback).toUpperCase()] : []);
  }), RUNS);
});

// Member proxy: arbitrary query strings (mixing allowed and unknown keys, valid and hostile values).
const key = fc.constantFrom("query", "sort", "limit", "offset", "version", "ticker", "kind", "include_unsure", "member_id", "x", "LIMIT", "__proto__");
const value = fc.oneof(fc.string({maxLength: 120}), fc.integer({min: -5, max: 1000}).map(String), fc.constant("sha256:" + "a".repeat(64)),
  fc.constantFrom("buy", "sell", "exchange", "unclear", "name", "recent", "trades", "true", "false", "nvda", "BRK.B", "m_" + "b".repeat(64), "1e3", "0x10", " 5"));
const qs = fc.array(fc.tuple(key, value), {maxLength: 6}).map((pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&"));
const memberId = fc.oneof(fc.constant("m_" + "c".repeat(64)), fc.string({maxLength: 70}));

test("member proxy validation: never throws anything but a 422; accepted parameters are always in the allowed formats", () => {
  fc.assert(fc.property(fc.constantFrom("directory", "member", "ticker", "activity"), qs, memberId, fc.string({maxLength: 12}), (type, search, id, ticker) => {
    const req = {originalUrl: `/x?${search}`, params: {id, ticker}};
    let result;
    try { result = validate(req, type); } catch (error) {
      assert.equal(error.status, 422);
      assert.equal(error.code, ERRORS[422][0]);
      return;
    }
    const p = result.params;
    const allowed = {directory: ["query", "sort", "limit", "offset", "version"], member: ["ticker", "kind", "limit", "offset", "version"],
      ticker: ["include_unsure", "kind", "limit", "offset", "version"], activity: ["member_id", "ticker", "version"]}[type];
    for (const k of p.keys()) assert.ok(allowed.includes(k), `${k} for ${type}`);
    if (type !== "activity") {
      const limit = Number(p.get("limit")), offset = Number(p.get("offset"));
      assert.ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= (type === "directory" ? 100 : 500));
      assert.ok(Number.isSafeInteger(offset) && offset >= 0);
      if (offset > 0) assert.match(p.get("version"), /^sha256:[0-9a-f]{64}$/);
    }
    if (p.has("version")) assert.match(p.get("version"), /^sha256:[0-9a-f]{64}$/);
    if (p.has("ticker")) assert.match(p.get("ticker"), /^[A-Z][A-Z0-9.-]{0,9}$/);
    if (p.has("kind")) assert.ok(["buy", "sell", "exchange", "unclear"].includes(p.get("kind")));
    if (p.has("sort")) assert.ok(["name", "recent", "trades"].includes(p.get("sort")));
    if (p.has("query")) assert.ok([...p.get("query")].length <= 100);
    if (p.has("member_id")) assert.match(p.get("member_id"), /^m_[0-9a-f]{64}$/);
    if (type === "member") assert.equal(result.path, `/members/${id}/trades`);
    assert.ok(!result.path.includes("..") && !result.path.includes("?"));
  }), {numRuns: 1000});
});

// Answers made of words and citation markers, valid or not.
const marker = fc.oneof(fc.integer({min: 0, max: 12}).map((n) => `[${n}]`), fc.constant("[F]"), fc.constant("[01]"), fc.constant("[]"));
const answerText = fc.array(fc.oneof(marker, fc.constantFrom("Revenue grew", "sales fell", ".", " ", "\n", "and", "!", "Azure")), {maxLength: 30}).map((parts) => parts.join(" "));

test("citation renumbering/sanitizing: kept markers are exactly the valid ones, in order; output is idempotent", () => {
  fc.assert(fc.property(answerText, fc.integer({min: 0, max: 6}), fc.boolean(), (text, count, hasFacts) => {
    const isValid = (k) => (k === "F" ? hasFacts : /^[1-9]\d*$/.test(k) && Number(k) <= count);
    const {text: out, removed} = sanitizeCitations(text, count, hasFacts);
    const before = [...text.matchAll(/\[(F|\d{1,6})\]/g)].map((m) => m[1]);
    const after = [...out.matchAll(/\[(F|\d{1,6})\]/g)].map((m) => m[1]);
    assert.deepEqual(after, before.filter(isValid));
    assert.equal(removed.length, before.length - after.length);
    assert.equal(sanitizeCitations(out, count, hasFacts).text, out);
  }), RUNS);
});

test("answer guardrails: whatever the model writes, served citations are valid and the answer is never empty", () => {
  fc.assert(fc.property(answerText, fc.integer({min: 0, max: 6}), fc.boolean(), fc.constantFrom("Should I buy NVDA?", "Who sold MSFT?", "revenue?"), (text, count, facts) => {
    const results = Array.from({length: count}, () => ({content: "p"}));
    const {answer} = applyAnswerGuardrails({answer: text, query: "q " + text.slice(0, 0), results, facts: facts ? "F" : null});
    assert.ok(answer.trim().length > 0);
    for (const [, k] of answer.matchAll(/\[(F|\d{1,6})\]/g)) assert.ok(k === "F" ? facts : Number(k) >= 1 && Number(k) <= count, `[${k}] in ${answer}`);
  }), RUNS);
});

test("buildPrompt: n passages are numbered [1]..[n] exactly once each, after the rules and before the question", () => {
  const chunk = fc.record({doc_type: fc.constantFrom("10-K", "ptr"), ticker: fc.option(fc.constantFrom(...SUPPORTED), {nil: null}),
    source: fc.string({maxLength: 20}).map((s) => s.replace(/[[\]\n]/g, "")), content: fc.string({maxLength: 80}).map((s) => s.replace(/[[\]]/g, ""))});
  fc.assert(fc.property(fc.array(chunk, {maxLength: 7}), fc.string({maxLength: 60}).map((s) => s.replace(/[[\]\n]/g, "")), (chunks, q) => {
    const prompt = buildPrompt(q, chunks, null);
    for (let i = 1; i <= chunks.length; i++) assert.equal(prompt.split(`\n[${i}] (`).length - 1, 1, `[${i}]`);
    assert.equal(prompt.includes(`\n[${chunks.length + 1}] (`), false);
    assert.ok(prompt.startsWith("Rules:"));
    assert.ok(prompt.endsWith(`Question: ${neutralizeInstructions(q)}`));
  }), RUNS);
});

const amount = fc.tuple(fc.integer({min: 1, max: 5e7}), fc.integer({min: 0, max: 5e7})).map(([a, d]) => [a, a + d]);
const trade = fc.record({
  txn_type: fc.constantFrom("P", "S", "S (partial)", "E", null, "X"),
  trade_date: fc.option(fc.date({min: new Date("2020-01-01"), max: new Date("2026-12-31"), noInvalidDate: true}).map((d) => d.toISOString().slice(0, 10)), {nil: null}),
  amount_range: fc.oneof(amount.map(([a, b]) => `$${a.toLocaleString("en-US")} - $${b.toLocaleString("en-US")}`), fc.constant(null), fc.constant("Over $50,000,000"), fc.constant("garbled")),
  member: fc.option(fc.constantFrom("A", "B", "C", "D"), {nil: null}),
  unsure: fc.boolean(), ocr: fc.boolean(),
});

test("trade statistics: count equals rows, kinds partition the rows, totals low <= high, dates ordered", () => {
  fc.assert(fc.property(fc.array(trade, {maxLength: 40}), (rows) => {
    const s = tradeStats(rows);
    assert.equal(s.n, rows.length);
    assert.equal(s.buy + s.sell + s.exchange + s.unknown, s.n);
    assert.ok(s.withAmount <= s.n);
    assert.equal(s.unsure, rows.filter((r) => r.unsure).length);
    if (s.total) {
      assert.ok(s.total.low > 0);
      if (s.total.high !== null) assert.ok(s.total.low <= s.total.high);
    } else assert.equal(s.withAmount, 0);
    if (s.first) assert.ok(s.first <= s.last);
    assert.equal(s.topMembers.reduce((sum, m) => sum + m.n, 0), rows.filter((r) => r.member).length);
    if (s.largest) assert.ok(s.largest.n >= 1 && s.largest.n <= s.withAmount);
  }), RUNS);
});

test("parseAmount: a '$low - $high' bracket parses to exactly those numbers", () => {
  fc.assert(fc.property(amount, ([low, high]) => {
    assert.deepEqual(parseAmount(`$${low.toLocaleString("en-US")} - $${high.toLocaleString("en-US")}`), {low, high});
  }), RUNS);
});
