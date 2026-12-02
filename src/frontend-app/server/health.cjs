'use strict';
// GET /api/health: version plus whether each upstream answers. Always 200 while Express is up ("degraded" when an
// upstream fails), so it is safe for post-deploy smoke tests. Checks are bounded (timeoutMs each, run in parallel),
// cached for ttlMs and single-flight, so a burst of requests causes at most one round of upstream calls.
function createHealth({version = '0.0.0', revision = null, checks = {}, ttlMs = 15000, timeoutMs = 4000, now = Date.now} = {}) {
  let cached = null, pending = null;
  async function probe(check) {
    const started = now();
    const controller = new AbortController();
    let timer;
    try {
      // Races checks that ignore their signal too; the abort also cancels cooperative ones (fetch).
      await Promise.race([Promise.resolve().then(() => check({signal: controller.signal})), new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(new Error('timeout')); reject(controller.signal.reason); }, timeoutMs);
      })]);
      return {ok: true, ms: now() - started};
    } catch {
      // Never forward upstream error text: it can carry URLs or tokens.
      return {ok: false, ms: now() - started};
    } finally {
      clearTimeout(timer);
    }
  }
  async function run() {
    const names = Object.keys(checks);
    const results = await Promise.all(names.map(name => probe(checks[name])));
    const upstreams = Object.fromEntries(names.map((name, i) => [name, results[i]]));
    return {status: results.every(r => r.ok) ? 'ok' : 'degraded', version, revision, upstreams, checked_at: new Date(now()).toISOString()};
  }
  async function snapshot() {
    if (cached && now() - cached.at < ttlMs) return cached.body;
    pending ||= run().then(body => { cached = {at: now(), body}; return body; }).finally(() => { pending = null; });
    return pending;
  }
  async function handler(req, res) {
    res.set('Cache-Control', 'no-store').json(await snapshot());
  }
  return {handler, snapshot};
}
module.exports = {createHealth};
