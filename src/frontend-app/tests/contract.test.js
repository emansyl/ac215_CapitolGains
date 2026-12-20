// Contract tests: every JSON response from the real createApp (fixture upstreams over HTTP, the same harness the
// Playwright flows use) is validated against openapi.yaml, success and error responses alike. The last test checks
// that every operation in the spec was exercised, so a new route without a contract (or a stale spec) fails too.
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const Ajv2020 = require("ajv/dist/2020").default;
const YAML = require("yaml");
const {start} = require("../e2e/fixture-server.cjs");
const {createApp} = require("../server/app.cjs");
const {createReportService} = require("../server/reports.cjs");
const {createRuntime} = require("../server/runtime.cjs");
const {loadOpenApi, SPEC} = require("../server/openapi.cjs");
const {createSiteAuth,makeConfig} = require("../server/site-auth.cjs");

const spec = YAML.parse(fs.readFileSync(SPEC, "utf8"));
const ajv = new Ajv2020({strict: false, allErrors: true, validateFormats: false});
ajv.addSchema(spec, "openapi");
const exercised = new Set();
const pointer = (...parts) => parts.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/");

// The response object for (route template, method, status), following a components/responses $ref.
function responseSchemaRef(template, method, status) {
  const operation = spec.paths[template]?.[method];
  assert.ok(operation, `${method.toUpperCase()} ${template} is not in openapi.yaml`);
  const response = operation.responses[String(status)];
  assert.ok(response, `${method.toUpperCase()} ${template} has no ${status} response in openapi.yaml`);
  exercised.add(`${method} ${template}`);
  if (response.$ref) return `openapi${response.$ref}/content/application~1json/schema`;
  return `openapi#/${pointer("paths", template, method, "responses", status, "content", "application/json", "schema")}`;
}

function assertContract(template, method, status, body) {
  const validate = ajv.getSchema(responseSchemaRef(template, method, status)) || ajv.compile({$ref: responseSchemaRef(template, method, status)});
  assert.ok(validate(body), `${method.toUpperCase()} ${template} ${status}: ${ajv.errorsText(validate.errors)}\n${JSON.stringify(body).slice(0, 400)}`);
}

let harness, reportServer, failingServer;
const listen = (app) => new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;

before(async () => {
  harness = await start({port: 0, distDir: path.join(__dirname, "no-dist")});
  // The live report service (getReport + search) over an injected database and embedder.
  const report = require("./fixtures/report.json");
  const context = require("./fixtures/context.json");
  const runtime = createRuntime({env: {EMBEDDER_URL: "http://embed.test"}, logger: () => {}, fetchImpl: async () => Response.json({vectors: [[1, 0]]})});
  const reports = createReportService({...runtime, pool: {query: async (sql) => ({rows: sql.includes("FROM chunks") ? context.results
    : [{report, data_version: report.data_version}]})}});
  reportServer = await listen(createApp({reports, openapi: loadOpenApi()}));
  const down = createReportService({...createRuntime({env: {}, logger: () => {}, fetchImpl: async () => { throw new Error("down"); }}),
    pool: {query: async () => { throw new Error("database down"); }}});
  failingServer = await listen(createApp({reports: down}));
});
after(async () => {
  await harness.close();
  for (const s of [reportServer, failingServer]) await new Promise((r) => s.close(r));
});

const control = (route) => fetch(harness.url + route, {method: "POST"});
async function call(base, route, init) {
  const response = await fetch(base + route, init);
  const type = response.headers.get("content-type") || "";
  return {status: response.status, type, body: type.includes("json") ? await response.json() : await response.text()};
}
const post = (body) => ({method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
async function check(base, template, method, route, init, expectedStatus) {
  const res = await call(base, route, init);
  assert.equal(res.status, expectedStatus, `${route}: ${JSON.stringify(res.body).slice(0, 200)}`);
  assert.match(res.type, /application\/json/);
  assertContract(template, method, res.status, res.body);
  return res.body;
}

test("health, config and the spec itself match the contract", async () => {
  await check(harness.url, "/health", "get", "/health", undefined, 200);
  const health = await check(harness.url, "/api/health", "get", "/api/health", undefined, 200);
  assert.deepEqual(Object.keys(health.upstreams).sort(), ["llm", "trade_api"]);
  await check(harness.url, "/api/config", "get", "/api/config", undefined, 200);
  const served = await check(harness.url, "/api/openapi.json", "get", "/api/openapi.json", undefined, 200);
  assert.deepEqual(served, spec, "the served document is openapi.yaml");
});

test("password-protected API responses and authenticated config match the contract", async () => {
  const siteAuth=createSiteAuth({env:{SITE_AUTH_CONFIG:JSON.stringify(makeConfig('fixture-only-long-password'))}});
  const server=await listen(createApp({siteAuth}));
  try {
    await check(urlOf(server),"/api/config","get","/api/config",undefined,401);
    const response=await call(urlOf(server),"/api/config",{headers:{Authorization:'Bearer '+siteAuth.issueToken(600)}});
    assert.equal(response.status,200);assertContract("/api/config","get",200,response.body);
    assert.equal(response.body.auth_enabled,true);
  } finally {await new Promise(r=>server.close(r));}
});

test("members, member trades, ticker trades and activity: 200, 404, 409, 422, 503", async () => {
  const dir = await check(harness.url, "/api/members", "get", "/api/members?limit=5", undefined, 200);
  const id = dir.members[0].id;
  await check(harness.url, "/api/members", "get", "/api/members?offset=5&version=sha256:" + "0".repeat(64), undefined, 409);
  await check(harness.url, "/api/members", "get", "/api/members?limit=0", undefined, 422);
  await check(harness.url, "/api/members/{id}/trades", "get", `/api/members/${id}/trades?kind=buy`, undefined, 200);
  await check(harness.url, "/api/members/{id}/trades", "get", `/api/members/m_${"0".repeat(64)}/trades`, undefined, 404);
  await check(harness.url, "/api/members/{id}/trades", "get", "/api/members/not-an-id/trades", undefined, 422);
  await check(harness.url, "/api/members/{id}/trades", "get", `/api/members/${id}/trades?offset=1&version=sha256:${"1".repeat(64)}`, undefined, 409);
  await check(harness.url, "/api/trades/{ticker}", "get", "/api/trades/nvda?limit=3", undefined, 200);
  await check(harness.url, "/api/trades/{ticker}", "get", "/api/trades/NVDA?offset=1&version=sha256:" + "2".repeat(64), undefined, 409);
  await check(harness.url, "/api/trades/{ticker}", "get", "/api/trades/NVDA?include_unsure=maybe", undefined, 422);
  await check(harness.url, "/api/activity", "get", "/api/activity", undefined, 200);
  await check(harness.url, "/api/activity", "get", `/api/activity?member_id=m_${"0".repeat(64)}`, undefined, 404);
  await check(harness.url, "/api/activity", "get", "/api/activity?ticker=NVDA&member_id=x", undefined, 422);
  await check(harness.url, "/api/activity", "get", "/api/activity?version=sha256:" + "3".repeat(64), undefined, 409);
  await control("/__test/trades/down");
  try {
    for (const [template, route] of [["/api/members", "/api/members"], ["/api/members/{id}/trades", `/api/members/${id}/trades`],
      ["/api/trades/{ticker}", "/api/trades/NVDA"], ["/api/activity", "/api/activity"]]) await check(harness.url, template, "get", route, undefined, 503);
    const health = await check(harness.url, "/api/health", "get", "/api/health", undefined, 200);
    assert.equal(health.status, "degraded");
    assert.equal(health.upstreams.trade_api.ok, false);
  } finally { await control("/__test/reset"); }
});

test("ask (JSON): answer, answer-less context when the model is down, 400, 413, 422", async () => {
  const answered = await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "Who sold MSFT?", ticker: "MSFT"}), 200);
  assert.equal(typeof answered.answer, "string");
  await control("/__test/llm/down");
  try {
    const failed = await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "How did NVIDIA revenue change?"}), 200);
    assert.equal(failed.answer, null);
    assert.equal(failed.retryable, true);
  } finally { await control("/__test/reset"); }
  await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "  "}), 400);
  await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "x".repeat(17000)}), 413);
  await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "How did Tesla revenue change?"}), 422);
  await control("/__test/ask-limit/0.5");
  try {
    await check(harness.url, "/api/ask", "post", "/api/ask", post({query: "How did NVIDIA revenue change?"}), 429);
    await check(harness.url, "/api/ask/stream", "post", "/api/ask/stream", post({query: "How did NVIDIA revenue change?"}), 429);
  } finally { await control("/__test/reset"); }
});

test("ask stream: JSON errors before the stream; every SSE payload matches its documented schema", async () => {
  await check(harness.url, "/api/ask/stream", "post", "/api/ask/stream", post({query: ""}), 400);
  await check(harness.url, "/api/ask/stream", "post", "/api/ask/stream", post({query: "revenue", ticker: "TSLA"}), 422);
  const res = await call(harness.url, "/api/ask/stream", post({query: "Who sold MSFT?"}));
  assert.equal(res.status, 200);
  assert.match(res.type, /text\/event-stream/);
  const events = res.body.split("\n\n").filter((f) => f.startsWith("event:")).map((f) => {
    const [event, data] = f.split("\n");
    return {event: event.slice(7), data: JSON.parse(data.slice(6))};
  });
  assert.deepEqual([...new Set(events.map((e) => e.event))], ["status", "context", "delta", "done"]);
  const context = ajv.compile({$ref: "openapi#/components/schemas/AskContext"});
  assert.ok(context(events[1].data), ajv.errorsText(context.errors));
  const answer = ajv.compile({$ref: "openapi#/components/schemas/AskResponse"});
  assert.ok(answer({...events[1].data, ...events.at(-1).data}), ajv.errorsText(answer.errors));
  // The description promises this order.
  assert.deepEqual(events.slice(0, 3).map((e) => e.event), ["status", "context", "status"]);
});

test("report and search: 200, 400 bad ticker, 404 unknown ticker, 503 database down", async () => {
  const base = urlOf(reportServer), broken = urlOf(failingServer);
  await check(base, "/api/report/{ticker}", "get", "/api/report/nvda", undefined, 200);
  const unknown = await check(base, "/api/report/{ticker}", "get", "/api/report/TSLA", undefined, 404);
  assert.ok(unknown.tickers.includes("NVDA"));
  await check(base, "/api/report/{ticker}", "get", "/api/report/%3Cscript%3E", undefined, 400);
  await check(broken, "/api/report/{ticker}", "get", "/api/report/MSFT", undefined, 503);
  await check(base, "/api/search", "post", "/api/search", post({query: "How did NVIDIA revenue change?"}), 200);
  await check(base, "/api/search", "post", "/api/search", post({query: " "}), 400);
  await check(broken, "/api/search", "post", "/api/search", post({query: "revenue"}), 503);
  await check(base, "/api/search", "post", "/api/search", post({query: "x".repeat(17000)}), 413);
});

test("the spec documents exactly the routes createApp mounts, and every operation was exercised", () => {
  // The validator really rejects drift: the pre-MS4 report error body (no code/retryable) breaks the contract.
  const errorSchema = ajv.compile({$ref: "openapi#/components/schemas/Error"});
  assert.equal(errorSchema({error: "Report failed, see logs/frontend-app.log."}), false);
  assert.equal(ajv.compile({$ref: "openapi#/components/schemas/Page"})({total: "3"}), false);
  const documented = Object.entries(spec.paths).flatMap(([template, ops]) => Object.keys(ops).map((method) => `${method} ${template}`));
  assert.deepEqual([...exercised].sort(), documented.sort());
  const source = fs.readFileSync(path.join(__dirname, "../server/app.cjs"), "utf8");
  const mounted = [...source.matchAll(/app\.(get|post|use)\('(\/(?:api\/)?[a-z/:.]+)'/g)].map(([, , route]) => route.replace(/:(\w+)/g, "{$1}"))
    .filter((route) => route !== "/api");
  for (const route of mounted) assert.ok(Object.keys(spec.paths).some((t) => t === route || t.startsWith(route + "/")), `${route} is not documented`);
});
