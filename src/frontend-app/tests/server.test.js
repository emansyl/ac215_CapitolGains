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
