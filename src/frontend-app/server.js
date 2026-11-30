// Production composition (React dist + member proxy + streaming chat) and helper facade for legacy tests.
const path = require('node:path');
const {createRuntime} = require('./server/runtime.cjs');
const {createReportService} = require('./server/reports.cjs');
const {createApp} = require('./server/app.cjs');
const {createChatService, createChatHandlers} = require('./server/chat.cjs');
const {createAnswerCache} = require('./server/answer-cache.cjs');
const {createMemberProxy} = require('./server/member-proxy.cjs');
let defaults;
function getDefaults() {
 if (!defaults) {
  const runtime = createRuntime();
  const reports = createReportService(runtime);
  const service = createChatService({retrieve: reports.retrieve, factsForTickers: reports.factsForTickers,
   cache: createAnswerCache({pool: runtime.pool}), fetchImpl: runtime.fetchImpl, authHeaders: runtime.authHeaders,
   llmUrl: runtime.config.llmUrl, model: runtime.config.model, logger: runtime.logger});
  const chat = createChatHandlers({service});
  const members = createMemberProxy({baseUrl: runtime.config.tradeApiUrl, authHeaders: runtime.authHeaders,
   fetchImpl: runtime.fetchImpl, logger: runtime.logger});
  // Production never serves fixtures: demo_data is fixed false here; only e2e/fixture-server.cjs sets true.
  const app = createApp({reports, chat, members, logger: runtime.logger,
   staticDir: path.join(__dirname, 'dist'), publicConfig: {demo_data: false}});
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
