// Per-client rate limit on the two Ask routes.
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createApp} = require("../server/app.cjs");
const {createRateLimiter, askLimitFromEnv} = require("../server/rate-limit.cjs");

async function withApp(app, run) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try { await run((route, options) => fetch(`http://127.0.0.1:${server.address().port}${route}`, options)); }
  finally { await new Promise((r) => server.close(r)); }
}
const ask = (ip) => ({method: "POST", headers: {"Content-Type": "application/json", "X-Forwarded-For": ip}, body: JSON.stringify({query: "q"})});

test("ask routes return a typed 429 with Retry-After past the limit, per client IP from X-Forwarded-For", async () => {
  const chat = {ask: (req, res) => res.json({ok: true}), stream: (req, res) => res.json({ok: true})};
  const members = {router: require("express").Router().get("/", (req, res) => res.json({members: []}))};
  await withApp(createApp({chat, members, askLimiter: createRateLimiter({limit: 2})}), async (request) => {
    assert.equal((await request("/api/ask", ask("203.0.113.1"))).status, 200);
    assert.equal((await request("/api/ask/stream", ask("203.0.113.1"))).status, 200); // both routes share the client's budget
    const limited = await request("/api/ask", ask("203.0.113.1"));
    assert.equal(limited.status, 429);
    const after = Number(limited.headers.get("retry-after"));
    assert.ok(after >= 1 && after <= 60);
    assert.deepEqual(await limited.json(), {error: `Too many questions in a short time. Wait ${after} seconds and try again.`, code: "rate_limited", retryable: true});
    assert.equal((await request("/api/ask/stream", ask("203.0.113.1"))).status, 429);
    // Another client (as Cloud Run's proxy reports it) has its own budget; other routes are never limited.
    assert.equal((await request("/api/ask", ask("198.51.100.7"))).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await request("/api/members", {headers: {"X-Forwarded-For": "203.0.113.1"}})).status, 200);
  });
});

test("windows reset, the client table stays bounded, and the limit comes from ASK_RATE_LIMIT (0 disables)", () => {
  let t = 0;
  const limiter = createRateLimiter({limit: 1, windowMs: 1000, maxClients: 3, now: () => t});
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("a").allowed, false);
  t = 1000;
  assert.equal(limiter.take("a").allowed, true, "new window");
  for (const k of ["b", "c", "d", "e"]) limiter.take(k);
  assert.ok(limiter.size() <= 3);
  assert.equal(askLimitFromEnv({}), 10);
  assert.equal(askLimitFromEnv({ASK_RATE_LIMIT: "25"}), 25);
  assert.equal(askLimitFromEnv({ASK_RATE_LIMIT: "0"}), 0);
  assert.equal(askLimitFromEnv({ASK_RATE_LIMIT: "lots"}), 10);
  let passed = 0;
  createRateLimiter({limit: 0}).middleware({ip: "x"}, {}, () => passed++);
  assert.equal(passed, 1);
});
