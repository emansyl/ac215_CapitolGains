// Compatibility facade and runnable legacy composition until P2 integration.
const path = require('node:path');
const {createRuntime} = require('./server/runtime.cjs');
const {createReportService} = require('./server/reports.cjs');
const {createApp} = require('./server/app.cjs');
let defaults;
function getDefaults() {
 if (!defaults) {
  const runtime = createRuntime();
  const reports = createReportService(runtime);
  const app = createApp({reports, chat: reports.legacyChat, members: reports.legacyMembers,
   logger: runtime.logger, staticDir: path.join(__dirname, 'public')});
  defaults = {runtime, reports, app};
 }
 return defaults;
}
const helpers = ["cleanQuery", "buildPrompt", "detectTickers", "factsFor", "mergeResults", "answerKey", "MAX_QUERY_CHARS", "parseAmount", "money", "tradeKind", "tradeStats", "tradeSummary", "fetchMatchedTrades", "factsWithTrades", "factsForTickers"];
for (const name of helpers) {
 Object.defineProperty(exports, name, {enumerable: true, get: () => getDefaults().reports[name]});
}
Object.defineProperty(exports, 'app', {enumerable: true, get: () => getDefaults().app});
exports.log = message => getDefaults().runtime.logger('legacy_log');
if (require.main === module) {
 const {app, runtime} = getDefaults();
 const port = process.env.PORT || 3000;
 const server = app.listen(port, () => runtime.logger('listening', {port}));
 process.once('SIGTERM', () => {
  server.close(async () => { await runtime.close(); });
 });
}
