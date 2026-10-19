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

test("detectTicker prefers the company named in the question over the open report", () => {
  const { detectTicker } = require("../server");
  assert.strictEqual(detectTicker("Who in Congress sold Microsoft stock?", "AAPL"), "MSFT");
  assert.strictEqual(detectTicker("NVDA supply chain risks", null), "NVDA");
  assert.strictEqual(detectTicker("What are the main risks?", "jpm"), "JPM");
  assert.strictEqual(detectTicker("Who purchased shares?", "TSLA"), null); // not one of the 5, and "purchased" isn't a name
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
