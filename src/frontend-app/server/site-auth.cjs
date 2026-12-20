'use strict';
// Shared-password portal. Node's scrypt/HMAC implementations handle password verification and signed sessions.
const crypto = require('node:crypto');
const {promisify} = require('node:util');
const {createRateLimiter} = require('./rate-limit.cjs');
const scrypt = promisify(crypto.scrypt);
const SESSION_SECONDS = 8 * 60 * 60;
const PASSWORD_OPTIONS = {N:16384, r:8, p:1, maxmem:64 * 1024 * 1024};
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeNext(value) {
 return typeof value === 'string' && value.startsWith('/') && !/^\/[/\\]/.test(value) && !/[\\\x00-\x20\x7f]/.test(value) && value.length < 2048 && !/^\/(?:login|auth)(?:[/?]|$)/.test(value) ? value : '/members';
}
function makeConfig(password) {
 if(typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 256) throw Error('Use a password of 12–256 bytes.');
 const salt = crypto.randomBytes(16).toString('hex');
 const hash = crypto.scryptSync(password, salt, 64, PASSWORD_OPTIONS).toString('hex');
 return {passwordHash:`scrypt$${salt}$${hash}`, sessionSecret:crypto.randomBytes(32).toString('hex')};
}
function createSessionCodec(config, now = Date.now) {
 if(!config || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(config.passwordHash || '') || !/^[a-f0-9]{64}$/.test(config.sessionSecret || '')) throw Error('SITE_AUTH_CONFIG has an invalid password hash or session secret.');
 const credential = crypto.createHash('sha256').update(config.passwordHash).digest('hex');
 function issueToken(seconds = SESSION_SECONDS) {
  if(!Number.isInteger(seconds) || seconds < 1 || seconds > SESSION_SECONDS) throw Error('Invalid session lifetime.');
  const iat = Math.floor(now()/1000);
  const body = Buffer.from(JSON.stringify({v:1, iat, exp:iat+seconds, credential, nonce:crypto.randomBytes(16).toString('hex')})).toString('base64url');
  return `${body}.${crypto.createHmac('sha256',config.sessionSecret).update(body).digest('base64url')}`;
 }
 function validToken(token) {
  if(typeof token !== 'string' || token.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [body, signature] = token.split('.');
  const actual = Buffer.from(signature, 'base64url');
  const expected = crypto.createHmac('sha256',config.sessionSecret).update(body).digest();
  if(actual.length !== expected.length || !crypto.timingSafeEqual(actual,expected)) return false;
  try {
   const value = JSON.parse(Buffer.from(body,'base64url').toString('utf8')), t = Math.floor(now()/1000);
   return value.v === 1 && value.credential === credential && Number.isInteger(value.iat) && Number.isInteger(value.exp) && value.iat <= t+5 && value.exp > t && value.exp-value.iat > 0 && value.exp-value.iat <= SESSION_SECONDS;
  } catch { return false; }
 }
 return {issueToken,validToken};
}
function createSiteAuth({env = process.env, now = Date.now} = {}) {
 if(!env.SITE_AUTH_CONFIG) {
  if(env.SITE_AUTH_REQUIRED === '1') throw Error('SITE_AUTH_CONFIG is required; refusing to start without authentication.');
  return {enabled:false};
 }
 let config;
 try { config = JSON.parse(env.SITE_AUTH_CONFIG); } catch { throw Error('SITE_AUTH_CONFIG must be valid JSON.'); }
 const {issueToken,validToken} = createSessionCodec(config,now);
 const express = require('express');
 const secure = env.SITE_AUTH_ALLOW_HTTP !== '1';
 if(!secure && (env.SITE_AUTH_REQUIRED === '1' || env.K_SERVICE || env.KUBERNETES_SERVICE_HOST)) throw Error('HTTP login is only allowed in local development.');
 const cookieName = secure ? '__Host-capitolgains_session' : 'capitolgains_session';
 const [,salt,expected] = config.passwordHash.split('$');
 const clientLimit = createRateLimiter({limit:5, windowMs:60000, now});
 const globalLimit = createRateLimiter({limit:30, windowMs:60000, maxClients:1, now});
 function authenticated(req) {
  const bearer = /^Bearer (\S+)$/.exec(req.get('authorization') || '');
  // CLI bearer tokens use HTTPS or kubectl's encrypted port-forward to the pod's loopback interface.
  if(bearer && (req.secure || ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))) return validToken(bearer[1]);
  const cookie = (req.get('cookie') || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='));
  return Boolean(cookie && validToken(cookie.slice(cookieName.length+1)));
 }
 function cookie(value, seconds) {
  return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
 }
 function loginPage(req,res,status=200,message='') {
  const next = safeNext(req.body?.next || req.query.next || (req.path === '/' ? '/members' : req.originalUrl));
  const allowForm = !secure || req.secure;
  const notice = message || (allowForm ? '' : 'Open the HTTPS address to sign in securely.');
  const form = allowForm ? `<form action="/auth/login" method="post"><input type="hidden" name="next" value="${escapeHtml(next)}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256" autofocus><button type="submit">Sign in</button></form>` : '';
  res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · CapitolGains</title><link rel="stylesheet" href="/auth/style.css"></head><body><main><a class="brand" href="/">Capitol<span>Gains</span></a><h1>Welcome back</h1><p>Enter the shared password to explore the records.</p>${notice ? `<p class="error" role="alert">${escapeHtml(notice)}</p>` : ''}${form}<p class="note">Access is limited to invited visitors.</p></main></body></html>`);
 }
 function sameOrigin(req) {
  try { const origin = new URL(req.get('origin')); return origin.host === req.get('host') && origin.protocol === req.protocol+':'; } catch { return false; }
 }
 const router = express.Router();
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');if(req.secure)res.set('Strict-Transport-Security','max-age=31536000');next();});
 router.get('/auth/style.css',(_req,res)=>res.type('css').send('body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f3ee;color:#152c28;font:17px system-ui,sans-serif}main{box-sizing:border-box;width:min(90vw,420px);background:#fff;border:1px solid #ddd8cc;border-radius:16px;padding:36px;box-shadow:0 12px 40px #152c2810}.brand{font-weight:800;font-size:25px;color:#152c28;text-decoration:none}.brand span{color:#87703f}h1{font-size:28px;margin:30px 0 12px}p{line-height:1.5;color:#52625d}form{display:grid;gap:10px;margin-top:26px}label{font-weight:600}input{box-sizing:border-box;width:100%;font:inherit;padding:12px;border:1px solid #8c9994;border-radius:8px}button{font:inherit;font-weight:700;padding:13px;border:0;border-radius:8px;background:#174f41;color:white;cursor:pointer}input:focus-visible,button:focus-visible{outline:3px solid #b8944e;outline-offset:3px}.error{color:#a12626}.note{font-size:13px;margin-bottom:0}'));
 router.get('/login',(req,res)=>authenticated(req) ? res.redirect(303,safeNext(req.query.next)) : loginPage(req,res));
 router.post('/auth/login',express.urlencoded({extended:false,limit:'2kb'}),express.json({limit:'2kb'}),async(req,res,next)=>{
  try {
   if(!sameOrigin(req)) return res.status(403).json({error:'Sign in from this site.',code:'invalid_origin',retryable:false});
   if(secure && !req.secure) return loginPage(req,res,426,'Use HTTPS to sign in securely.');
   const perClient = clientLimit.take(req.ip), total = globalLimit.take('all');
   if(!perClient.allowed || !total.allowed) {
    res.set('Retry-After',String(Math.max(perClient.retryAfterS,total.retryAfterS)));
    return loginPage(req,res,429,'Too many attempts. Wait a minute and try again.');
   }
   const password = req.body?.password;
   if(typeof password !== 'string' || Buffer.byteLength(password) > 256) return loginPage(req,res,401,'The password was not accepted.');
   const actual = await scrypt(password,salt,64,PASSWORD_OPTIONS);
   if(!crypto.timingSafeEqual(actual,Buffer.from(expected,'hex'))) return loginPage(req,res,401,'The password was not accepted.');
   res.set('Set-Cookie',cookie(issueToken(),SESSION_SECONDS));
   return res.redirect(303,safeNext(req.body.next));
  } catch(error) { return next(error); }
 });
 router.post('/auth/logout',(req,res)=>{
  if(!sameOrigin(req)) return res.status(403).json({error:'Sign out from this site.',code:'invalid_origin',retryable:false});
  res.set('Set-Cookie',cookie('',0)).redirect(303,'/login');
 });
 function gate(req,res,next) {
  res.set('Cache-Control','private, no-store');
  if(authenticated(req)) {req.siteAuthenticated=true;return next();}
  if(req.path === '/') return loginPage(req,res);
  if(req.path === '/api' || req.path.startsWith('/api/')) return res.status(401).json({error:'Your session has ended. Sign in again.',code:'authentication_required',retryable:false,login_url:'/login'});
  return res.redirect(303,'/login?next='+encodeURIComponent(safeNext(req.originalUrl)));
 }
 return {enabled:true, router, gate, issueToken, validToken};
}
module.exports = {createSiteAuth, createSessionCodec, makeConfig, safeNext, SESSION_SECONDS};
