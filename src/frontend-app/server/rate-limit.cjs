'use strict';
// Per-client limit for the Ask routes: each answer can hold an LLM slot for up to 90 s, so one client must not be able
// to queue unbounded generations. Fixed one-minute windows per req.ip (createApp trusts one proxy hop, so on Cloud
// Run req.ip is the caller from X-Forwarded-For). In memory and per instance: a cheap guard, not a quota system.
// The table is bounded: expired windows are pruned, and past maxClients the oldest entry is evicted.
function createRateLimiter({limit = 10, windowMs = 60000, maxClients = 10000, now = Date.now} = {}) {
  const clients = new Map();
  function take(key) {
    const t = now();
    let entry = clients.get(key);
    if (!entry || t - entry.start >= windowMs) {
      if (entry) clients.delete(key);
      if (clients.size >= maxClients) {
        for (const [k, e] of clients) if (t - e.start >= windowMs) clients.delete(k);
        if (clients.size >= maxClients) clients.delete(clients.keys().next().value);
      }
      entry = {start: t, count: 0};
      clients.set(key, entry);
    }
    entry.count += 1;
    return {allowed: entry.count <= limit, retryAfterS: Math.max(1, Math.ceil((entry.start + windowMs - t) / 1000))};
  }
  function middleware(req, res, next) {
    if (!(limit > 0)) return next();
    const {allowed, retryAfterS} = take(req.ip || req.socket?.remoteAddress || 'unknown');
    if (allowed) return next();
    res.set('Retry-After', String(retryAfterS)).status(429).json({
      error: `Too many questions in a short time. Wait ${retryAfterS} seconds and try again.`, code: 'rate_limited', retryable: true});
  }
  return {middleware, take, size: () => clients.size};
}
// ASK_RATE_LIMIT questions per minute per client (default 10; 0 turns the limit off).
function askLimitFromEnv(env = process.env) {
  const value = Number(env.ASK_RATE_LIMIT ?? 10);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 10;
}
module.exports = {createRateLimiter, askLimitFromEnv};
