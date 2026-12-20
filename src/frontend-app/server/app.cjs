const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const {safeLogger} = require('./runtime.cjs');
// Client routes that may receive index.html on a direct visit or reload. Everything else 404s.
const CLIENT_ROUTE = /^\/(?:members(?:\/[^/]+)?|companies(?:\/[^/]+)?)?\/?$/;
// Security headers for every response (no helmet dependency). The CSP fits the Vite build: one module script and
// one stylesheet from /assets, styles set through the CSSOM (React style props), fetch/SSE to the same origin only.
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
 "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
const SECURITY_HEADERS = Object.freeze({
 'Content-Security-Policy': CSP,
 'X-Content-Type-Options': 'nosniff',
 'Referrer-Policy': 'strict-origin-when-cross-origin',
 'X-Frame-Options': 'DENY',
 'Cross-Origin-Opener-Policy': 'same-origin',
 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
});
const notFound = res => res.status(404).json({error:'Not found.',code:'not_found',retryable:false});
function createApp({reports, chat, members, health, openapi, askLimiter, logger, staticDir, siteAuth, publicConfig = {demo_data:false},
 trustProxy = 1, instance = require('node:os').hostname()} = {}) {
 const app = express();
 app.disable('x-powered-by');
 // Cloud Run puts one proxy in front: trust exactly that hop, so req.ip is the client from X-Forwarded-For.
 // On GKE the L4 load balancer adds no hop (TRUST_PROXY=0), so a client-sent X-Forwarded-For is ignored there.
 app.set('trust proxy', trustProxy);
 const log = safeLogger(logger);
 const handler = fn => (req,res,next) => Promise.resolve().then(() => fn(req,res,next)).catch(next);
 const config = Object.freeze({demo_data: publicConfig?.demo_data === true, ...(siteAuth?.enabled ? {auth_enabled:true} : {})});
 // X-Served-By names the instance (the pod name on Kubernetes), so scaling shows up in responses.
 app.use((req,res,next) => { res.set(SECURITY_HEADERS); res.set('X-Served-By', instance); next(); });
 app.get('/health', (req,res) => res.set('Cache-Control','no-store').json({status:'ok'}));
 if(siteAuth?.enabled) app.use(siteAuth.router,siteAuth.gate);
 app.use(express.json({limit:'16kb'}));
 if (health?.handler) app.get('/api/health', handler(health.handler));
 // Read-only API description (openapi.yaml, parsed once by the caller).
 if (openapi) app.get('/api/openapi.json', (req,res) => res.set('Cache-Control',siteAuth?.enabled ? 'private, no-store' : 'public, max-age=300').json(openapi));
 app.get('/api/config', (req,res) => res.set('Cache-Control','no-store').json(config));
 if (reports?.getReport) app.get('/api/report/:ticker', handler(reports.getReport));
 if (reports?.search) app.post('/api/search', handler(reports.search));
 // Only the Ask routes are rate limited (each can hold an LLM slot for up to 90 s).
 const limit = askLimiter?.middleware || ((req,res,next) => next());
 if (chat?.ask) app.post('/api/ask', limit, handler(chat.ask));
 if (chat?.stream) app.post('/api/ask/stream', limit, handler(chat.stream));
 if (members?.router) app.use('/api/members', members.router);
 if (members?.tickerTrades) app.get('/api/trades/:ticker', handler(members.tickerTrades));
 if (members?.activity) app.get('/api/activity', handler(members.activity));
 app.use('/api', (req,res) => res.status(404).json({error:'API route not found.',code:'not_found',retryable:false}));
 if (staticDir) {
  const root = path.resolve(staticDir);
  const indexFile = path.join(root, 'index.html');
  // Hashed build assets are immutable; everything else (index.html, og.png) revalidates.
  app.use(express.static(root, {index:false, fallthrough:true, setHeaders(res, file) {
   res.set('Cache-Control', siteAuth?.enabled ? 'private, no-store' : file.startsWith(path.join(root, 'assets') + path.sep) ? 'public, max-age=31536000, immutable' : 'no-cache');
  }}));
  app.get(CLIENT_ROUTE, (req,res,next) => {
   if (!req.accepts('html') || !fs.existsSync(indexFile)) return next();
   res.set('Cache-Control',siteAuth?.enabled ? 'private, no-store' : 'no-cache');
   res.sendFile(indexFile);
  });
 }
 // Unknown extensionless page visits get the app's own "Page not found" view with a real 404 status.
 app.use((req,res) => {
  const page = staticDir && ['GET','HEAD'].includes(req.method) && !path.extname(req.path) && req.accepts(['json','html']) === 'html';
  const indexFile = page && path.join(path.resolve(staticDir), 'index.html');
  if (page && fs.existsSync(indexFile)) return res.status(404).set('Cache-Control',siteAuth?.enabled ? 'private, no-store' : 'no-cache').sendFile(indexFile);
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
// Proxy hops in front of the app (TRUST_PROXY): 1 on Cloud Run, the default; 0 on GKE behind the L4 load balancer.
function trustProxyFromEnv(env = process.env) {
 const n = Number(env.TRUST_PROXY);
 return env.TRUST_PROXY !== undefined && env.TRUST_PROXY !== '' && Number.isInteger(n) && n >= 0 ? n : 1;
}
module.exports = {createApp, trustProxyFromEnv, CLIENT_ROUTE, SECURITY_HEADERS};
