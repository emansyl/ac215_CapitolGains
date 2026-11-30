const express = require('express');
const path = require('node:path');
const {safeLogger} = require('./runtime.cjs');
function createApp({reports, chat, members, logger, staticDir, publicConfig = {demo_data:false}} = {}) {
 const app = express();
 const log = safeLogger(logger);
 const handler = fn => (req,res,next) => Promise.resolve().then(() => fn(req,res,next)).catch(next);
 app.use(express.json({limit:'16kb'}));
 app.get('/health', (req,res) => res.json({status:'ok'}));
 if (reports?.getReport) app.get('/api/report/:ticker', handler(reports.getReport));
 if (reports?.search) app.post('/api/search', handler(reports.search));
 if (chat?.ask) app.post('/api/ask', handler(chat.ask));
 if (chat?.stream) app.post('/api/ask/stream', handler(chat.stream));
 if (members?.router) app.use('/api/members', members.router);
 if (members?.tickerTrades) app.get('/api/trades/:ticker', handler(members.tickerTrades));
 app.use('/api', (req,res) => res.status(404).json({error:'API route not found.',code:'not_found',retryable:false}));
 if (staticDir) app.use(express.static(path.resolve(staticDir)));
 app.use((err,req,res,next) => {
  if (res.headersSent) return next(err);
  const oversized = err.type === 'entity.too.large';
  const malformed = err.type === 'entity.parse.failed';
  const status = oversized ? 413 : malformed ? 400 : 500;
  log('request_error', {status});
  res.status(status).json({error:oversized ? 'Request body too large.' : malformed ? 'Malformed JSON.' : 'Internal server error.',
   code:oversized ? 'body_too_large' : malformed ? 'invalid_json' : 'internal_error', retryable:status === 500});
 });
 return app;
}
module.exports = {createApp};
