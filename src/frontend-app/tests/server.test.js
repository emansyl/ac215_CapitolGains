// Run with: npm test (or node --test). No database or model needed: these cover input handling and the prompt.
const { test } = require("node:test");
const assert = require("node:assert");
const { app, cleanQuery, buildPrompt, MAX_QUERY_CHARS } = require("../server");

test("cleanQuery trims whitespace and caps the length", () => {
  assert.strictEqual(cleanQuery("  who sold MSFT?  "), "who sold MSFT?");
  assert.strictEqual(cleanQuery("x".repeat(2000)).length, MAX_QUERY_CHARS);
  assert.strictEqual(cleanQuery(undefined), "");
});

test("buildPrompt numbers each chunk so the answer can cite [1]..[n]", () => {
  const chunks = [
    { doc_type: "ptr", ticker: null, source: "house/ptr-pdfs/2026/1.pdf", content: "Sold Microsoft (MSFT)" },
    { doc_type: "10-K", ticker: "MSFT", source: "10k/MSFT/2026-06-30.htm", content: "Revenue grew" },
  ];
  const prompt = buildPrompt("Who sold MSFT?", chunks);
  assert.match(prompt, /\[1\] \(ptr, house\/ptr-pdfs\/2026\/1.pdf\)\nSold Microsoft/);
  assert.match(prompt, /\[2\] \(10-K MSFT, 10k\/MSFT\/2026-06-30.htm\)\nRevenue grew/);
  assert.match(prompt, /Question: Who sold MSFT\?$/);
});

test("/health answers without touching the database or models", async () => {
  const server = app.listen(0);
  try {
    const resp = await fetch(`http://localhost:${server.address().port}/health`);
    assert.strictEqual(resp.status, 200);
    assert.deepStrictEqual(await resp.json(), { status: "ok" });
  } finally {
    server.close();
  }
});

for (const path of ["/api/search", "/api/ask"]) {
  test(`${path} rejects an empty question without touching the database`, async () => {
    const server = app.listen(0);
    try {
      const resp = await fetch(`http://localhost:${server.address().port}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "   " }),
      });
      assert.strictEqual(resp.status, 400);
      // Both routes use the typed error shape {error, code, retryable} (openapi.yaml#/components/schemas/Error).
      assert.deepStrictEqual(await resp.json(), path === "/api/ask"
        ? { error: "Enter a question and a valid ticker.", code: "invalid_input", retryable: false }
        : { error: "Type a question first.", code: "invalid_input", retryable: false });
    } finally {
      server.close();
    }
  });
}

test("detectTickers finds every company named, else falls back to the open report", () => {
  const { detectTickers } = require("../server");
  assert.deepStrictEqual(detectTickers("Who in Congress sold Microsoft stock?", "AAPL"), ["MSFT"]);
  assert.deepStrictEqual(detectTickers("Compare Apple and NVDA supply chain risks", "JPM"), ["AAPL", "NVDA"]);
  assert.deepStrictEqual(detectTickers("What are the main risks?", "jpm"), ["JPM"]);
  assert.deepStrictEqual(detectTickers("Who purchased shares?", "TSLA"), []); // not one of the 5: search all
});

test("mergeResults sorts by similarity and drops a PTR returned for two tickers", () => {
  const { mergeResults } = require("../server");
  const ptr = { source: "house/1.pdf", content: "(AAPL) ... (MSFT)", similarity: 0.7 };
  const merged = mergeResults([
    [{ source: "10k/AAPL.htm", content: "a", similarity: 0.6 }, ptr],
    [{ source: "10k/MSFT.htm", content: "m", similarity: 0.8 }, { ...ptr }],
  ]);
  assert.deepStrictEqual(merged.map((r) => r.source), ["10k/MSFT.htm", "house/1.pdf", "10k/AAPL.htm"]);
});

test("buildPrompt puts the exact numbers first as [F] when there are facts", () => {
  const chunks = [{ doc_type: "10-K", ticker: "AAPL", section: "Item 7", source: "10k/AAPL/2025-09-27.htm", content: "Net sales rose" }];
  const prompt = buildPrompt("How did revenue change?", chunks, "Apple Inc. (AAPL)\n- Revenue: FY2024 $391.0B, FY2025 $416.2B");
  assert.match(prompt, /do not calculate new ones/);
  assert.match(prompt, /\[F\] Apple Inc\. \(AAPL\)\n- Revenue: FY2024 \$391\.0B/);
  assert.match(prompt, /\[1\] \(10-K AAPL Item 7, 10k\/AAPL\/2025-09-27.htm\)\nNet sales rose/);
  assert.ok(prompt.indexOf("[F]") < prompt.indexOf("[1]"));
});

test("factsFor adds House trades only for questions about trading", () => {
  const { factsFor } = require("../server");
  const row = { facts: "Revenue: FY2025 $1.0B.", trades: "Rep. A: sell of ACME on 2026-09-01." };
  assert.strictEqual(factsFor("How did revenue change?", row), "Revenue: FY2025 $1.0B.");
  assert.match(factsFor("Who in Congress sold it?", row), /House trades:\nRep\. A: sell/);
  assert.strictEqual(factsFor("anything", null), null);
});

test("answerKey changes with the prompt, so new data or a new question never reuses an old answer", () => {
  const { answerKey } = require("../server");
  assert.strictEqual(answerKey("same prompt"), answerKey("same prompt"));
  assert.notStrictEqual(answerKey("Revenue: FY2025 $1.0B."), answerKey("Revenue: FY2025 $1.1B."));
  assert.match(answerKey("x"), /^[0-9a-f]{64}$/);
});

test("the model name has one source (OLLAMA_MODEL) and is part of the cache key, so a new model never reuses old answers", async () => {
  const { answerKey } = require("../server");
  const { createRuntime, DEFAULT_MODEL } = require("../server/runtime.cjs");
  const { createChatService } = require("../server/chat.cjs");
  const { createAnswerCache } = require("../server/answer-cache.cjs");
  assert.strictEqual(createRuntime({ env: {} }).config.model, DEFAULT_MODEL);
  assert.strictEqual(createRuntime({ env: { OLLAMA_MODEL: "llama3.2:3b" } }).config.model, "llama3.2:3b");
  assert.strictEqual(answerKey("same prompt"), answerKey("same prompt", DEFAULT_MODEL));
  assert.notStrictEqual(answerKey("same prompt", "gemma3:1b"), answerKey("same prompt", "llama3.2:3b"));
  // The chat service looks the answer up under its own model's key and stores rows tagged with that model.
  const keys = [], inserts = [];
  const pool = { query: async ({ text, values }) => { if (text.startsWith("INSERT")) inserts.push(values); return { rows: [] }; } };
  for (const model of ["gemma3:1b", "llama3.2:3b"]) {
    const service = createChatService({ model, retrieve: async () => [{ content: "Evidence", source: "s", doc_type: "10-K" }],
      factsForTickers: async () => ({ facts: null, summary: null }), generate: async () => "Answer [1]",
      cache: { get: async (key, options) => { keys.push(key); return createAnswerCache({ pool, model }).get(key, options); },
        set: (key, answer, options) => createAnswerCache({ pool, model }).set(key, answer, options) } });
    await service.answer(await service.prepare({ query: "Apple revenue" }));
  }
  assert.strictEqual(new Set(keys).size, 2);
  assert.deepStrictEqual(inserts.map((v) => v[1]), ["gemma3:1b", "llama3.2:3b"]);
});

// --- Trade questions: stats from the trade-matcher (MS3) ---------------------------------------------------------
const {
  parseAmount, money, tradeKind, tradeStats, tradeSummary, fetchMatchedTrades, factsWithTrades,
} = require("../server");

const TRADES = [
  { member: "Kevin Hern", txn_type: "S (partial)", trade_date: "2026-08-21", amount_range: "$15,001 - $50,000" },
  { member: "David Taylor", txn_type: "S", trade_date: "2026-08-26", amount_range: "$15,001 - $50,000" },
  { member: "Kevin Hern", txn_type: "S", trade_date: "2026-08-22", amount_range: "$15,001 - $50,000" },
  { member: "Kevin Hern", txn_type: "P", trade_date: "2026-01-14", amount_range: "$1,001 - $15,000", unsure: true },
  { member: "Jane Doe", txn_type: null, trade_date: "2026-03-02", amount_range: null, ocr: true }, // scanned: no type/amount
];

test("parseAmount reads PTR brackets, open-ended amounts, and skips missing ones", () => {
  assert.deepStrictEqual(parseAmount("$15,001 - $50,000"), { low: 15001, high: 50000 });
  assert.deepStrictEqual(parseAmount("Over $50,000,000"), { low: 50000001, high: null });
  assert.strictEqual(parseAmount(null), null); // OCR rows: not $0
  assert.strictEqual(parseAmount("see attached"), null);
});

test("money abbreviates dollar amounts", () => {
  assert.strictEqual(money(1001), "$1K");
  assert.strictEqual(money(250021), "$250K");
  assert.strictEqual(money(1215000), "$1.2M");
  assert.strictEqual(money(5000000), "$5M");
});

test("tradeKind reads sell/buy from the question", () => {
  assert.strictEqual(tradeKind("Who in congress sold Microsoft stock?"), "sell");
  assert.strictEqual(tradeKind("Which members bought NVDA?"), "buy");
  assert.strictEqual(tradeKind("Did anyone purchase Apple?"), "buy");
  assert.strictEqual(tradeKind("Who traded MSFT?"), null);
  assert.strictEqual(tradeKind("Who bought or sold MSFT?"), null);
});

test("tradeStats counts types, adds up ranges, and groups the largest bracket by member", () => {
  const s = tradeStats(TRADES);
  assert.strictEqual(s.n, 5);
  assert.deepStrictEqual([s.buy, s.sell, s.exchange, s.unknown], [1, 3, 0, 1]); // "S (partial)" is a sell
  assert.deepStrictEqual([s.first, s.last], ["2026-01-14", "2026-08-26"]);
  assert.deepStrictEqual(s.total, { low: 46004, high: 165000 }); // the OCR row has no amount and adds nothing
  assert.strictEqual(s.withAmount, 4);
  assert.strictEqual(s.largest.amount, "$15,001 - $50,000");
  assert.strictEqual(s.largest.n, 3);
  assert.deepStrictEqual(s.largest.members, [{ name: "Kevin Hern", n: 2 }, { name: "David Taylor", n: 1 }]); // no repeats
  assert.deepStrictEqual(s.topMembers[0], { name: "Kevin Hern", n: 3 });
  assert.deepStrictEqual([s.unsure, s.ocr], [1, 1]);
});

test("tradeStats: an open-ended trade makes the total open-ended and is the largest", () => {
  const s = tradeStats([...TRADES, { member: "Big Spender", txn_type: "P", trade_date: "2026-05-01", amount_range: "Over $50,000,000" }]);
  assert.strictEqual(s.total.high, null);
  assert.deepStrictEqual(s.largest.members, [{ name: "Big Spender", n: 1 }]);
  assert.match(tradeSummary("MSFT", s), /totaling over \$50M\. The largest was Over \$50,000,000, by Big Spender\./);
});

test("tradeSummary writes the answer's first lines from the stats", () => {
  const all = tradeSummary("MSFT", tradeStats(TRADES));
  assert.match(all, /^House members reported 5 trades of MSFT between Jan 2026 and Aug 2026 \(1 buy, 3 sells, 1 unknown\), totaling \$46K to \$165K\./);
  assert.match(all, /The largest were 3 trades of \$15,001 - \$50,000, by Kevin Hern \(2\), David Taylor \(1\)\./);
  assert.match(all, /Most active traders: Kevin Hern \(3\), David Taylor \(1\), Jane Doe \(1\)\./);
  assert.match(all, /Not counted: 1 trade without an amount\./);
  assert.strictEqual(tradeSummary("ACME", tradeStats([]), "sell"), "No House sales of ACME found in the trade reports we have.");
});

test("factsWithTrades: a 'sold' question counts only sales, and notes scanned forms left out", () => {
  const row = { facts: "Revenue: FY2025 $1.0B.", trades: "Rep. A: sell of MSFT on 2026-09-01." };
  const { facts, summary } = factsWithTrades("Who in congress sold Microsoft?", row, "MSFT", { trades: TRADES });
  assert.match(summary, /^House members reported 3 sales of MSFT in Aug 2026, totaling \$45K to \$150K\./);
  assert.match(summary, /Most active sellers: Kevin Hern \(2\), David Taylor \(1\)\./);
  assert.match(summary, /Not counted: 1 trade from scanned forms that don't show buy or sell\./);
  assert.match(facts, /^Revenue: FY2025 \$1\.0B\.\nHouse trades in MSFT \(all matched trade reports\):\nHouse members reported 3 sales/);
  assert.doesNotMatch(facts, /Rep\. A/); // the old MS2 list is replaced, not appended
});

test("factsWithTrades: non-trade questions and a down trade-matcher keep the MS2 behavior", () => {
  const row = { facts: "Revenue: FY2025 $1.0B.", trades: "Rep. A: sell of MSFT on 2026-09-01." };
  assert.deepStrictEqual(factsWithTrades("How did revenue change?", row, "MSFT", { trades: TRADES }), { facts: "Revenue: FY2025 $1.0B.", summary: null });
  const down = factsWithTrades("Who sold MSFT?", row, "MSFT", null);
  assert.match(down.facts, /House trades:\nRep\. A: sell/);
  assert.strictEqual(down.summary, null);
  assert.match(factsWithTrades("Who sold MSFT?", null, "MSFT", { trades: TRADES }).facts, /^House trades in MSFT/); // no report row
});

test("buildPrompt tells the model the trade numbers are already shown", () => {
  const { facts } = factsWithTrades("Who sold MSFT?", null, "MSFT", { trades: TRADES });
  assert.match(buildPrompt("Who sold MSFT?", [], facts), /already shown to the user above your answer/);
  assert.doesNotMatch(buildPrompt("Revenue?", [], "Revenue: FY2025 $1.0B."), /already shown/);
});

test("fetchMatchedTrades calls the trade-matcher, and returns null when it fails or has no predictions", async () => {
  const fake = require("http").createServer((req, res) => {
    const json = (body) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url.startsWith("/trades/MSFT")) json({ ticker: "MSFT", count: 5, predictions_version: "v1", trades: TRADES });
    else if (req.url.startsWith("/trades/NVDA")) json({ ticker: "NVDA", count: 0, predictions_version: null, trades: [] });
    else res.writeHead(500).end();
  }).listen(0);
  try {
    const base = `http://localhost:${fake.address().port}`;
    assert.strictEqual((await fetchMatchedTrades("MSFT", base)).count, 5);
    assert.strictEqual(await fetchMatchedTrades("NVDA", base), null); // cold start / no predictions -> not "0 trades"
    assert.strictEqual(await fetchMatchedTrades("AAPL", base), null); // 500 -> fall back
    assert.strictEqual(await fetchMatchedTrades("MSFT", ""), null); // not configured
    assert.strictEqual(await fetchMatchedTrades("MSFT", "http://localhost:1"), null); // unreachable
  } finally {
    fake.close();
  }
});

test("truncated_summary_qualifies_counts_and_totals and exchange_counts_visible", () => {
  const trades = [...TRADES, { ...TRADES[0], txn_type: "E" }];
  const { facts, summary } = factsWithTrades("Who in congress traded Microsoft?", null, "MSFT", { count: 40, trades });
  assert.match(summary, /^Summary covers the newest 6 returned records out of 40 matched records; counts, totals, members and dates outside that subset are not included\./);
  assert.match(summary, /1 exchange/);
  assert.match(facts, /House trades in MSFT \(newest 6 of 40 matched trade reports\)/);
});

test("truncated_zero_sales_not_global_absence", () => {
  const buys = TRADES.filter((t) => t.txn_type === "P");
  const { summary } = factsWithTrades("Who in congress sold Microsoft?", null, "MSFT", { count: 900, trades: buys });
  assert.match(summary, /^No House sales of MSFT in the newest \d+ returned records out of 900 matched records; this does not show there are none\./);
  assert.doesNotMatch(summary, /found in the trade reports we have/);
});

test("parent_abort_is_not_optional_trade_fallback", async () => {
  const controller = new AbortController(); controller.abort(Object.assign(new Error("gone"), { code: "cancelled" }));
  await assert.rejects(fetchMatchedTrades("MSFT", "http://trades.test", { signal: controller.signal }), { code: "cancelled" });
});
