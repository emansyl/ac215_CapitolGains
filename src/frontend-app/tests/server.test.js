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
      assert.deepStrictEqual(await resp.json(), { error: "Type a question first." });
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

// --- Trade questions: stats from the trade-matcher (MS3) ---------------------------------------------------------
const { parseAmount, money, tradeStats, tradeFacts, fetchMatchedTrades, factsWithTrades } = require("../server");

const TRADES = [
  { member: "Kevin Hern", txn_type: "S (partial)", trade_date: "2026-08-21", amount_range: "$15,001 - $50,000" },
  { member: "David Taylor", txn_type: "S", trade_date: "2026-08-26", amount_range: "$15,001 - $50,000" },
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

test("tradeStats counts types, adds up ranges, and finds the largest bracket with ties", () => {
  const s = tradeStats(TRADES);
  assert.strictEqual(s.n, 4);
  assert.deepStrictEqual([s.buy, s.sell, s.exchange, s.unknown], [1, 2, 0, 1]); // "S (partial)" is a sell
  assert.deepStrictEqual([s.first, s.last], ["2026-01-14", "2026-08-26"]);
  assert.deepStrictEqual(s.total, { low: 31003, high: 115000 }); // the OCR row has no amount and adds nothing
  assert.strictEqual(s.withAmount, 3);
  assert.strictEqual(s.largest.amount, "$15,001 - $50,000");
  assert.deepStrictEqual(s.largest.trades.map((t) => t.member), ["Kevin Hern", "David Taylor"]); // a tie lists both
  assert.deepStrictEqual(s.topMember, { name: "Kevin Hern", n: 2 });
  assert.deepStrictEqual([s.unsure, s.ocr], [1, 1]);
});

test("tradeStats: an open-ended trade makes the total open-ended and is the largest", () => {
  const s = tradeStats([...TRADES, { member: "Big Spender", txn_type: "P", trade_date: "2026-05-01", amount_range: "Over $50,000,000" }]);
  assert.strictEqual(s.total.high, null);
  assert.strictEqual(s.largest.trades[0].member, "Big Spender");
  assert.match(tradeFacts("MSFT", s), /Total amount: over \$50M/);
});

test("tradeFacts writes every number the model may use", () => {
  const facts = tradeFacts("MSFT", tradeStats(TRADES), 30);
  assert.match(facts, /House trades in MSFT \(every matched trade, newest 4 of 30\)/);
  assert.match(facts, /4 trades between 2026-01-14 and 2026-08-26: 1 buy, 2 sells, 1 of unknown type\./);
  assert.match(facts, /Total amount: \$31K to \$115K .*1 trade without an amount/);
  assert.match(facts, /Largest: \$15,001 - \$50,000, 2 trades, by Kevin Hern \(sell, 2026-08-21\); David Taylor \(sell, 2026-08-26\)/);
  assert.match(facts, /Most active: Kevin Hern, 2 trades\./);
  assert.strictEqual(tradeFacts("ACME", tradeStats([])), "House trades in ACME: none found in the PTRs we have.");
});

test("factsWithTrades uses the trade-matcher only for trade questions, and falls back to the MS2 list", () => {
  const row = { facts: "Revenue: FY2025 $1.0B.", trades: "Rep. A: sell of MSFT on 2026-09-01." };
  const matched = { count: 4, trades: TRADES };
  const trade = factsWithTrades("Who in Congress sold Microsoft?", row, "MSFT", matched);
  assert.match(trade, /^Revenue: FY2025 \$1\.0B\.\nHouse trades in MSFT/);
  assert.doesNotMatch(trade, /Rep\. A/); // the old MS2 list is replaced, not appended
  assert.strictEqual(factsWithTrades("How did revenue change?", row, "MSFT", matched), "Revenue: FY2025 $1.0B.");
  assert.match(factsWithTrades("Who sold MSFT?", row, "MSFT", null), /House trades:\nRep\. A: sell/); // API down
  assert.match(factsWithTrades("Who sold MSFT?", null, "MSFT", matched), /^House trades in MSFT/); // no report row
});

test("buildPrompt asks for count, dates, total and largest when trade stats are in [F]", () => {
  const prompt = buildPrompt("Who sold MSFT?", [], tradeFacts("MSFT", tradeStats(TRADES)));
  assert.match(prompt, /how many trades there were .* the total amount, and the largest trade/);
  assert.doesNotMatch(buildPrompt("Revenue?", [], "Revenue: FY2025 $1.0B."), /largest trade/);
});

test("fetchMatchedTrades calls the trade-matcher, and returns null when it fails", async () => {
  const fake = require("http").createServer((req, res) => {
    if (req.url.startsWith("/trades/MSFT")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ticker: "MSFT", count: 4, predictions_version: "v1", trades: TRADES }));
    } else if (req.url.startsWith("/trades/NVDA")) { // trade-matcher up, but no predictions loaded
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ticker: "NVDA", count: 0, predictions_version: null, trades: [] }));
    } else {
      res.writeHead(500).end();
    }
  }).listen(0);
  try {
    const base = `http://localhost:${fake.address().port}`;
    const body = await fetchMatchedTrades("MSFT", base);
    assert.strictEqual(body.count, 4);
    assert.strictEqual(await fetchMatchedTrades("AAPL", base), null); // 500 -> fall back
    assert.strictEqual(await fetchMatchedTrades("NVDA", base), null); // no predictions -> fall back, not "0 trades"
    assert.strictEqual(await fetchMatchedTrades("MSFT", ""), null); // not configured
    assert.strictEqual(await fetchMatchedTrades("MSFT", "http://localhost:1"), null); // unreachable
  } finally {
    fake.close();
  }
});
