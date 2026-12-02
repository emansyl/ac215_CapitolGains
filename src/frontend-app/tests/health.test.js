// GET /api/health, GET /api/openapi.json and the security headers on every response.
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createApp, SECURITY_HEADERS} = require("../server/app.cjs");
const {createHealth} = require("../server/health.cjs");
const {loadOpenApi} = require("../server/openapi.cjs");

async function withApp(app, run) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try { await run((route, options) => fetch(`http://127.0.0.1:${server.address().port}${route}`, options)); }
  finally { await new Promise((r) => server.close(r)); }
}

test("health reports version and each upstream; one failure means degraded, never a 5xx or leaked error text", async () => {
  const health = createHealth({version: "1.2.3", revision: "rev-9", checks: {
    database: async () => {}, llm: async () => { throw new Error("http://llm.internal token=secret"); },
  }});
  await withApp(createApp({health}), async (request) => {
    const response = await request("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.status, "degraded");
    assert.equal(body.version, "1.2.3");
    assert.equal(body.revision, "rev-9");
    assert.equal(body.upstreams.database.ok, true);
    assert.equal(body.upstreams.llm.ok, false);
    assert.doesNotMatch(JSON.stringify(body), /secret|llm\.internal/);
    // The liveness route is unchanged.
    assert.deepEqual(await (await request("/health")).json(), {status: "ok"});
  });
});

test("health checks are bounded by a timeout, cached for the TTL and single-flight", async () => {
  let calls = 0, clock = 0;
  const health = createHealth({ttlMs: 1000, timeoutMs: 30, now: () => clock, checks: {
    slow: () => { calls++; return new Promise(() => {}); }, // never settles: the timeout must answer
  }});
  const [a, b] = await Promise.all([health.snapshot(), health.snapshot()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.deepEqual(a.upstreams.slow.ok, false);
  await health.snapshot();
  assert.equal(calls, 1, "served from cache inside the TTL");
  clock += 1001;
  const fresh = await health.snapshot();
  assert.equal(calls, 2);
  assert.equal(fresh.status, "degraded");
  const ok = await createHealth({checks: {a: async () => {}}}).snapshot();
  assert.equal(ok.status, "ok");
});

test("production composition wires /api/health with database, embedder and llm checks, plus the trade API when configured", async () => {
  const {spawnSync} = require("node:child_process");
  const script = `process.env.TRADE_API_URL='http://trades.invalid';process.env.DATABASE_URL='postgresql://x@127.0.0.1:1/x';
   process.env.EMBEDDER_URL='http://127.0.0.1:1';process.env.LLM_URL='http://127.0.0.1:1';
   const {app}=require(${JSON.stringify(path.resolve(__dirname, "../server.js"))});
   const s=app.listen(0,async()=>{const r=await fetch('http://127.0.0.1:'+s.address().port+'/api/health');const b=await r.json();
   const spec=await (await fetch('http://127.0.0.1:'+s.address().port+'/api/openapi.json')).json();
   console.log(JSON.stringify({status:r.status,names:Object.keys(b.upstreams).sort(),health:b.status,version:b.version,openapi:spec.openapi}));process.exit(0);});`;
  const result = spawnSync(process.execPath, ["-e", script], {encoding: "utf8", timeout: 20000, cwd: os.tmpdir()});
  const line = result.stdout.trim().split("\n").filter((l) => l.startsWith("{")).at(-1);
  assert.ok(line, result.stderr);
  assert.deepEqual(JSON.parse(line), {status: 200, names: ["database", "embedder", "llm", "trade_api"], health: "degraded",
    version: require("../package.json").version, openapi: "3.1.0"});
});

test("every response carries the security headers; the CSP allows only same-origin scripts, styles and connections", async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "cg-dist-"));
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>t</title>");
  try {
    await withApp(createApp({staticDir: dist}), async (request) => {
      for (const route of ["/health", "/members", "/api/unknown", "/nope", "/index.html"]) {
        const response = await request(route, {headers: {Accept: "text/html"}});
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(response.headers.get(name), value, `${name} on ${route}`);
        assert.equal(response.headers.get("x-powered-by"), null);
      }
    });
  } finally { fs.rmSync(dist, {recursive: true, force: true}); }
  const csp = SECURITY_HEADERS["Content-Security-Policy"];
  for (const directive of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'"]) assert.ok(csp.includes(directive), directive);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|\*/);
  assert.equal(SECURITY_HEADERS["X-Content-Type-Options"], "nosniff");
  assert.equal(SECURITY_HEADERS["Referrer-Policy"], "strict-origin-when-cross-origin");
});

test("/api/openapi.json serves the parsed openapi.yaml read-only; a broken spec disables the route instead of crashing", async () => {
  const spec = loadOpenApi();
  assert.equal(spec.openapi, "3.1.0");
  await withApp(createApp({openapi: spec}), async (request) => {
    const response = await request("/api/openapi.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), spec);
    assert.equal((await request("/api/openapi.json", {method: "POST"})).status, 404);
  });
  const broken = path.join(os.tmpdir(), `cg-openapi-${process.pid}.yaml`);
  fs.writeFileSync(broken, "openapi: [unclosed");
  try { assert.equal(loadOpenApi(broken), null); assert.equal(loadOpenApi(broken + ".missing"), null); } finally { fs.rmSync(broken); }
  await withApp(createApp({openapi: null}), async (request) => assert.equal((await request("/api/openapi.json")).status, 404));
});
