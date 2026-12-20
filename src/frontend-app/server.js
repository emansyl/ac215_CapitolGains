// Production composition (React dist + member proxy + streaming chat) and helper facade for legacy tests.
const path = require('node:path');
const {createRuntime} = require('./server/runtime.cjs');
const {createReportService} = require('./server/reports.cjs');
const {createApp, trustProxyFromEnv} = require('./server/app.cjs');
const {createChatService, createChatHandlers} = require('./server/chat.cjs');
const {createAnswerCache} = require('./server/answer-cache.cjs');
const {createMemberProxy} = require('./server/member-proxy.cjs');
const {createHealth} = require('./server/health.cjs');
const {createRateLimiter, askLimitFromEnv} = require('./server/rate-limit.cjs');
const {loadOpenApi} = require('./server/openapi.cjs');
const {requestJson} = require('./server/upstream.cjs');
const {version} = require('./package.json');
const {createSiteAuth} = require('./server/site-auth.cjs');

// Upstream reachability for GET /api/health: each check must resolve for "ok". Cloud Run services need the same
// identity token as real calls; the trade API is optional (unset locally means "not configured", not a failure).
function healthChecks(runtime) {
 const {config, pool, fetchImpl, authHeaders} = runtime;
 const get = url => ({signal}) => requestJson(url, {fetchImpl, authHeaders, signal, timeoutMs: 4000});
 return {
  database: () => pool.query('SELECT 1'),
  embedder: get(`${config.embedderUrl}/health`),
  llm: get(`${config.llmUrl}/api/version`),
  ...(config.tradeApiUrl ? {trade_api: get(`${config.tradeApiUrl.replace(/\/$/, '')}/health`)} : {}),
 };
}
let defaults;
function getDefaults() {
 if (!defaults) {
  const runtime = createRuntime();
  const reports = createReportService(runtime);
  const service = createChatService({retrieve: reports.retrieve, factsForTickers: reports.factsForTickers,
   cache: createAnswerCache({pool: runtime.pool, model: runtime.config.model}), fetchImpl: runtime.fetchImpl, authHeaders: runtime.authHeaders,
   llmUrl: runtime.config.llmUrl, model: runtime.config.model, logger: runtime.logger});
  const chat = createChatHandlers({service});
  const members = createMemberProxy({baseUrl: runtime.config.tradeApiUrl, authHeaders: runtime.authHeaders,
   fetchImpl: runtime.fetchImpl, logger: runtime.logger});
  // Production never serves fixtures: demo_data is fixed false here; only e2e/fixture-server.cjs sets true.
  const health = createHealth({version, revision: process.env.K_REVISION || process.env.GIT_SHA || null, checks: healthChecks(runtime)});
  const askLimiter = createRateLimiter({limit: askLimitFromEnv()});
  const app = createApp({reports, chat, members, health, openapi: loadOpenApi(), askLimiter, siteAuth:createSiteAuth(), logger: runtime.logger,
   staticDir: path.join(__dirname, 'dist'), publicConfig: {demo_data: false}, trustProxy: trustProxyFromEnv()});
  defaults = {runtime, reports, app};
 }
 return defaults;
}
const helpers = ["cleanQuery", "buildPrompt", "detectTickers", "factsFor", "mergeResults", "answerKey", "MAX_QUERY_CHARS", "parseAmount", "money", "tradeKind", "tradeStats", "tradeSummary", "fetchMatchedTrades", "factsWithTrades", "factsForTickers"];
for (const name of helpers) {
 Object.defineProperty(exports, name, {enumerable: true, get: () => getDefaults().reports[name]});
}
Object.defineProperty(exports, 'app', {enumerable: true, get: () => getDefaults().app});
exports.log = _message => getDefaults().runtime.logger('legacy_log');
if (require.main === module) {
 const {app, runtime} = getDefaults();
 const port = process.env.PORT || 3000;
 const server = app.listen(port, () => runtime.logger('listening', {port}));
 process.once('SIGTERM', () => {
  server.close(async () => { await runtime.close(); });
 });
}
