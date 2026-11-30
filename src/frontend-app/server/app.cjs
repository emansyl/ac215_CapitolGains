const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const {safeLogger} = require('./runtime.cjs');
// Client routes that may receive index.html on a direct visit or reload. Everything else 404s.
const CLIENT_ROUTE = /^\/(?:members(?:\/[^/]+)?|companies(?:\/[^/]+)?)?\/?$/;
const notFound = res => res.status(404).json({error:'Not found.',code:'not_found',retryable:false});
function createApp({reports, chat, members, logger, staticDir, publicConfig = {demo_data:false}} = {}) {
 const app = express();
 app.disable('x-powered-by');
 const log = safeLogger(logger);
 const handler = fn => (req,res,next) => Promise.resolve().then(() => fn(req,res,next)).catch(next);
 const config = Object.freeze({demo_data: publicConfig?.demo_data === true});
 app.use(express.json({limit:'16kb'}));
 app.get('/health', (req,res) => res.json({status:'ok'}));
 app.get('/api/config', (req,res) => res.set('Cache-Control','no-store').json(config));
 if (reports?.getReport) app.get('/api/report/:ticker', handler(reports.getReport));
 if (reports?.search) app.post('/api/search', handler(reports.search));
 if (chat?.ask) app.post('/api/ask', handler(chat.ask));
 if (chat?.stream) app.post('/api/ask/stream', handler(chat.stream));
 if (members?.router) app.use('/api/members', members.router);
 if (members?.tickerTrades) app.get('/api/trades/:ticker', handler(members.tickerTrades));
 if (members?.activity) app.get('/api/activity', handler(members.activity));
 app.use('/api', (req,res) => res.status(404).json({error:'API route not found.',code:'not_found',retryable:false}));
 if (staticDir) {
  const root = path.resolve(staticDir);
  const indexFile = path.join(root, 'index.html');
  // Hashed build assets are immutable; everything else (index.html, og.png) revalidates.
  app.use(express.static(root, {index:false, fallthrough:true, setHeaders(res, file) {
   res.set('Cache-Control', file.startsWith(path.join(root, 'assets') + path.sep) ? 'public, max-age=31536000, immutable' : 'no-cache');
  }}));
  app.get(CLIENT_ROUTE, (req,res,next) => {
   if (!req.accepts('html') || !fs.existsSync(indexFile)) return next();
   res.set('Cache-Control','no-cache');
   res.sendFile(indexFile);
  });
 }
 // Unknown extensionless page visits get the app's own "Page not found" view with a real 404 status.
 app.use((req,res) => {
  const page = staticDir && ['GET','HEAD'].includes(req.method) && !path.extname(req.path) && req.accepts(['json','html']) === 'html';
  const indexFile = page && path.join(path.resolve(staticDir), 'index.html');
  if (page && fs.existsSync(indexFile)) return res.status(404).set('Cache-Control','no-cache').sendFile(indexFile);
  notFound(res);
 });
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
module.exports = {createApp, CLIENT_ROUTE};
