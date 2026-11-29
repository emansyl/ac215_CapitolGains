// Real Express + Postgres integration; run via scripts/run_system_tests.sh.
const { before, beforeEach, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

if (!process.env.TEST_DATABASE_URL || !process.env.TEST_DOWNSTREAM_URL) {
  throw new Error("Run scripts/run_system_tests.sh --integration to start the isolated database and HTTP fixtures.");
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.EMBEDDER_URL = process.env.TEST_DOWNSTREAM_URL;
process.env.LLM_URL = process.env.TEST_DOWNSTREAM_URL;
process.env.TRADE_API_URL = process.env.TEST_DOWNSTREAM_URL;
delete process.env.USE_GCP_AUTH;
const { app, closeDatabase } = require("../../server");
const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
let server, base;

async function control(settings = {}) {
  const response = await fetch(`${process.env.TEST_DOWNSTREAM_URL}/__control`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
  });
  assert.equal(response.status, 200);
}
async function request(path, body) {
  const response = await fetch(base + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
before(async () => {
  assert.equal((await database.query("SELECT data_version FROM reports WHERE ticker='AAPL'")).rows[0].data_version, "ms4-fixture-v1");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => {
  await control();
  await database.query("TRUNCATE answers");
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDatabase();
  await database.end();
});

test("report API reads real seeded Postgres and distinguishes unknown and missing tickers", async () => {
  const report = await request("/api/report/msft");
  assert.equal(report.status, 200);
  assert.equal(report.body.company, "Microsoft Fixture Corp.");
  assert.equal(report.body.data_version, "ms4-fixture-v1");
  assert.equal((await request("/api/report/TSLA")).status, 404);
  assert.equal((await request("/api/report/AMZN")).status, 404);
});

test("retrieval embeds over HTTP and filters pgvector results to requested companies", async () => {
  const single = await request("/api/search", { query: "Microsoft revenue", ticker: "AAPL" });
  assert.equal(single.status, 200);
  assert.deepEqual(single.body.tickers, ["MSFT"]);
  assert.equal(single.body.results.length, 1);
  assert.equal(single.body.results[0].ticker, "MSFT");
  assert.equal(single.body.results[0].similarity, 1);
  const multiple = await request("/api/search", { query: "Compare Apple and Microsoft revenue" });
  assert.deepEqual(new Set(multiple.body.results.map((r) => r.ticker)), new Set(["AAPL", "MSFT"]));
  const all = await request("/api/search", { query: "revenue" });
  assert.equal(all.body.results.length, 3);
});

test("Ask returns facts, source passages, narrative and persists the exact answer cache", async () => {
  const payload = { query: "Microsoft revenue", ticker: "MSFT" };
  const first = await request("/api/ask", payload);
  assert.equal(first.status, 200);
  assert.equal(first.body.cached, false);
  assert.match(first.body.answer, /Synthetic fixture answer.*\[1\]/);
  assert.match(first.body.facts, /Microsoft Fixture/);
  assert.equal(first.body.results[0].source_url, "https://example.test/MSFT/10k");
  const second = await request("/api/ask", payload);
  assert.equal(second.body.cached, true);
  assert.equal(second.body.answer, first.body.answer);
  const state = await (await fetch(`${process.env.TEST_DOWNSTREAM_URL}/__state`)).json();
  assert.equal(state.generations, 1);
  assert.equal((await database.query("SELECT count(*)::int AS n FROM answers")).rows[0].n, 1);
});

test("trade proxy and Ask distinguish sale, purchase and all-trade questions", async () => {
  const trades = await request("/api/trades/msft");
  assert.equal(trades.body.count, 4);
  assert.equal(trades.body.predictions_version, "ms4-fixture-v1");
  const sales = await request("/api/ask", { query: "Who sold Microsoft?" });
  assert.match(sales.body.trade_summary, /2 sales of MSFT/);
  assert.match(sales.body.trade_summary, /Fixture Member One/);
  assert.doesNotMatch(sales.body.trade_summary, /Fixture Buyer/);
  const buys = await request("/api/ask", { query: "Who bought Microsoft?" });
  assert.match(buys.body.trade_summary, /1 purchase of MSFT/);
  const all = await request("/api/ask", { query: "Who traded Microsoft?" });
  assert.match(all.body.trade_summary, /4 trades of MSFT/);
});

test("empty matched trades produce an explicit empty summary", async () => {
  const answer = await request("/api/ask", { query: "Who sold NVIDIA?" });
  assert.match(answer.body.trade_summary, /No House sales of NVDA found/);
  assert.equal((await request("/api/trades/NVDA")).body.count, 0);
});

test("a failed matcher or unloaded predictions falls back to legacy report facts", async () => {
  for (const settings of [{ tradeStatus: 503 }, { predictionsReady: false }]) {
    await control(settings);
    await database.query("TRUNCATE answers");
    const response = await request("/api/ask", { query: "Who sold Microsoft?" });
    assert.equal(response.status, 200);
    assert.equal(response.body.trade_summary, null);
    assert.match(response.body.facts, /Legacy Fixture Member/);
  }
  await control({ tradeStatus: 503 });
  assert.equal((await request("/api/trades/MSFT")).status, 502);
});

test("an unavailable LLM preserves retrieved passages and facts", async () => {
  await control({ llmStatus: 503 });
  const response = await request("/api/ask", { query: "Microsoft revenue" });
  assert.equal(response.status, 200);
  assert.equal(response.body.answer, null);
  assert.match(response.body.error, /unavailable/);
  assert.equal(response.body.results.length, 1);
  assert.match(response.body.facts, /Revenue/);
});

test("embedder failure returns an error, and empty input is rejected before retrieval", async () => {
  await control({ embedStatus: 503 });
  assert.equal((await request("/api/search", { query: "Microsoft revenue" })).status, 500);
  assert.equal((await request("/api/ask", { query: "Microsoft revenue" })).status, 500);
  assert.equal((await request("/api/ask", { query: " " })).status, 400);
});

test("database errors produce a controlled API error", async () => {
  await database.query("ALTER TABLE reports RENAME TO reports_paused");
  try {
    const response = await request("/api/report/MSFT");
    assert.equal(response.status, 500);
    assert.match(response.body.error, /Report failed/);
  } finally {
    await database.query("ALTER TABLE reports_paused RENAME TO reports");
  }
});
