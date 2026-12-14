// Integration tests over HTTP against the seeded Compose stack (docker-compose.ci.yml): the real frontend image,
// a seeded pgvector Postgres and the downstream fixture (tests/fixtures/downstream.js). Started by
// scripts/run_system_tests.sh --integration, which sets TEST_BASE_URL, TEST_DOWNSTREAM_URL and TEST_DATABASE_URL.
const { before, beforeEach, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const BASE = process.env.TEST_BASE_URL, DOWNSTREAM = process.env.TEST_DOWNSTREAM_URL, DB = process.env.TEST_DATABASE_URL;
if (!BASE || !DOWNSTREAM || !DB) {
  throw new Error("Run scripts/run_system_tests.sh --integration to start the seeded database, fixture and app.");
}
const database = new Pool({ connectionString: DB });

async function control(settings = {}) {
  const response = await fetch(`${DOWNSTREAM}/__control`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
  });
  assert.equal(response.status, 200);
}
const fixtureState = async () => (await fetch(`${DOWNSTREAM}/__state`)).json();
async function get(path) {
  const response = await fetch(BASE + path, { headers: { Accept: "application/json" } });
  return { status: response.status, body: await response.json() };
}
async function post(path, body) {
  const response = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  const { rows } = await database.query("SELECT data_version FROM reports WHERE ticker = 'AAPL'");
  assert.equal(rows[0].data_version, "ms4-fixture-v1", "the seeded database is not the fixture database");
});
beforeEach(async () => {
  await control();
  await database.query("TRUNCATE answers");
});
after(async () => {
  await database.end();
});

test("report API reads the seeded Postgres and distinguishes unsupported and missing tickers", async () => {
  const report = await get("/api/report/msft");
  assert.equal(report.status, 200);
  assert.equal(report.body.company, "Microsoft Fixture Corp.");
  assert.equal(report.body.data_version, "ms4-fixture-v1");
  assert.equal(report.body.kpis[0].value, "$110.0B");
  const unsupported = await get("/api/report/TSLA");
  assert.equal(unsupported.status, 404);
  assert.deepEqual(unsupported.body.tickers, ["AAPL", "MSFT", "NVDA", "AMZN", "JPM"]);
  assert.equal((await get("/api/report/AMZN")).status, 404); // supported, but not in the seed
});

test("retrieval embeds over HTTP and filters pgvector results to the companies in the question", async () => {
  const single = await post("/api/search", { query: "Microsoft revenue", ticker: "AAPL" });
  assert.equal(single.status, 200);
  assert.deepEqual(single.body.tickers, ["MSFT"]);
  assert.equal(single.body.results.length, 1);
  assert.equal(single.body.results[0].ticker, "MSFT");
  assert.equal(single.body.results[0].similarity, 1);
  const multiple = await post("/api/search", { query: "Compare Apple and Microsoft revenue" });
  assert.deepEqual(new Set(multiple.body.results.map((r) => r.ticker)), new Set(["AAPL", "MSFT"]));
  const all = await post("/api/search", { query: "revenue" });
  assert.equal(all.body.results.length, 3);
});

test("Ask returns facts, passages and a generated answer, and the second identical question is served from the cache", async () => {
  const payload = { query: "Microsoft revenue", ticker: "MSFT" };
  const first = await post("/api/ask", payload);
  assert.equal(first.status, 200);
  assert.equal(first.body.cached, false);
  assert.match(first.body.answer, /Synthetic fixture answer.*\[1\]/);
  assert.match(first.body.facts, /Microsoft Fixture/);
  assert.equal(first.body.results[0].source_url, "https://example.test/MSFT/10k");
  assert.equal(first.body.data_version, "ms4-fixture-v1");
  const second = await post("/api/ask", payload);
  assert.equal(second.body.cached, true);
  assert.equal(second.body.answer, first.body.answer);
  assert.equal((await fixtureState()).generations, 1);
  assert.equal((await database.query("SELECT count(*)::int AS n FROM answers")).rows[0].n, 1);
});

test("Ask stream sends status, sources, deltas and then the complete answer as server-sent events", async () => {
  const response = await fetch(`${BASE}/api/ask/stream`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ query: "Microsoft revenue", ticker: "MSFT" }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const text = await response.text();
  const events = [...text.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map((m) => [m[1], JSON.parse(m[2])]);
  assert.deepEqual(events.slice(0, 2).map(([e]) => e), ["status", "context"]);
  assert.equal(events[0][1].stage, "retrieving");
  assert.equal(events[1][1].results[0].ticker, "MSFT");
  assert.match(events[1][1].facts, /Microsoft Fixture/);
  assert.ok(events.some(([e, d]) => e === "status" && d.stage === "generating"));
  assert.ok(events.filter(([e]) => e === "delta").length > 1, "the answer arrives in several chunks");
  const [event, done] = events.at(-1);
  assert.equal(event, "done");
  assert.match(done.answer, /Synthetic fixture answer/);
  assert.equal(done.cached, false);
});

test("ticker trades proxy and Ask distinguish sale, purchase and all-trade questions", async () => {
  const trades = await get("/api/trades/msft");
  assert.equal(trades.status, 200);
  assert.equal(trades.body.count, 4);
  assert.equal(trades.body.predictions_version, "ms4-fixture-v1");
  assert.match(trades.body.snapshot_version, /^sha256:[0-9a-f]{64}$/);
  const sales = await post("/api/ask", { query: "Who sold Microsoft?" });
  assert.match(sales.body.trade_summary, /2 sales of MSFT/);
  assert.equal(sales.body.answer, `${sales.body.trade_summary} [F]`);
  assert.match(sales.body.trade_summary, /Fixture Member One/);
  assert.doesNotMatch(sales.body.trade_summary, /Fixture Buyer/);
  const buys = await post("/api/ask", { query: "Who bought Microsoft?" });
  assert.match(buys.body.trade_summary, /1 purchase of MSFT/);
  const all = await post("/api/ask", { query: "Who traded Microsoft?" });
  assert.match(all.body.trade_summary, /4 trades of MSFT/);
});

test("no matched trades gives an explicit empty summary, not a missing one", async () => {
  const answer = await post("/api/ask", { query: "Who sold NVIDIA?" });
  assert.match(answer.body.trade_summary, /No House sales of NVDA found/);
  assert.equal((await get("/api/trades/NVDA")).body.count, 0);
});

test("a failed trade-matcher or unloaded predictions falls back to the MS2 trade facts", async () => {
  for (const settings of [{ tradeStatus: 503 }, { predictionsReady: false }]) {
    await control(settings);
    await database.query("TRUNCATE answers");
    const response = await post("/api/ask", { query: "Who sold Microsoft?" });
    assert.equal(response.status, 200);
    assert.equal(response.body.trade_summary, null);
    assert.match(response.body.facts, /Legacy Fixture Member/);
    const trades = await get("/api/trades/MSFT");
    assert.equal(trades.status, 503);
    assert.equal(trades.body.code, "unavailable");
    assert.equal(trades.body.retryable, true);
  }
});

test("member directory and member trades come through the proxy; bad input and unknown routes are typed errors", async () => {
  const directory = await get("/api/members");
  assert.equal(directory.status, 200);
  assert.equal(directory.body.total, 4);
  assert.deepEqual(directory.body.members.map((m) => m.name), ["Fixture Buyer", "Fixture Member One", "Fixture Member Two", "Fixture Scanned Member"]);
  const { id } = directory.body.members[0];
  assert.match(id, /^m_[0-9a-f]{64}$/);
  const trades = await get(`/api/members/${id}/trades`);
  assert.equal(trades.status, 200);
  assert.equal(trades.body.member.name, "Fixture Buyer");
  assert.equal(trades.body.trades.length, 2);
  const sells = await get(`/api/members/${id}/trades?kind=sell`);
  assert.equal(sells.body.trades.length, 0);
  const search = await get("/api/members?query=Scanned");
  assert.equal(search.body.total, 1);
  const missing = await get(`/api/members/m_${"0".repeat(64)}/trades`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "not_found");
  assert.equal((await get("/api/members?bogus=1")).status, 422);
  const unknown = await get("/api/does-not-exist");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, "not_found");
});

test("an unavailable LLM keeps the retrieved passages and facts", async () => {
  await control({ llmStatus: 503 });
  const response = await post("/api/ask", { query: "Microsoft revenue" });
  assert.equal(response.status, 200);
  assert.equal(response.body.answer, null);
  assert.equal(response.body.code, "generation_failed");
  assert.match(response.body.error, /unavailable/);
  assert.equal(response.body.results.length, 1);
  assert.match(response.body.facts, /Revenue/);
});

test("embedder failure is a typed upstream error, and bad input is rejected before retrieval", async () => {
  await control({ embedStatus: 503 });
  assert.equal((await post("/api/search", { query: "Microsoft revenue" })).status, 503);
  const ask = await post("/api/ask", { query: "Microsoft revenue" });
  assert.equal(ask.status, 502);
  assert.equal(ask.body.code, "upstream_error");
  await control();
  const empty = await post("/api/ask", { query: " " });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, "invalid_input");
  const outside = await post("/api/ask", { query: "How did Tesla revenue change?" });
  assert.equal(outside.status, 422);
  assert.equal(outside.body.code, "unsupported_scope");
  assert.equal((await fixtureState()).generations, 0);
});

test("database errors produce a controlled API error", async () => {
  await database.query("ALTER TABLE reports RENAME TO reports_paused");
  try {
    const response = await get("/api/report/MSFT");
    assert.equal(response.status, 503);
    assert.match(response.body.error, /unavailable/);
    assert.equal(response.body.code, "unavailable");
    assert.equal(response.body.retryable, true);
  } finally {
    await database.query("ALTER TABLE reports_paused RENAME TO reports");
  }
});
