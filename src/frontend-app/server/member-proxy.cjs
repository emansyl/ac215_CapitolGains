'use strict';
const express = require('express');

const MEMBER = /^m_[0-9a-f]{64}$/;
const VERSION = /^sha256:[0-9a-f]{64}$/;
const TICKER = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const ERRORS = {
  401: ['upstream_unauthorized', 'Trade service authentication failed.', true],
  403: ['upstream_forbidden', 'Trade service access unavailable.', true],
  404: ['not_found', 'Requested trade data is unavailable in the loaded snapshot.', false],
  409: ['snapshot_conflict', 'The trade dataset changed. Restart from the first page.', true],
  422: ['invalid_params', 'Invalid trade query parameters.', false],
  429: ['upstream_busy', 'Trade service is busy. Try again.', true],
  502: ['upstream_error', 'Trade service returned an invalid response.', true],
  503: ['unavailable', 'Trade data is temporarily unavailable. Try again.', true],
  504: ['upstream_timeout', 'Trade service timed out. Try again.', true],
};
const MEMBER_404 = 'Member unavailable in the loaded snapshot.';
const CLIENT_CLOSED = Symbol('client closed');
function failure(status) {
  const [code, message, retryable] = ERRORS[status];
  return Object.assign(new Error(message), {status, code, retryable});
}
function validate(req, type) {
  const extra = {directory: ['query', 'sort'], member: ['ticker', 'kind'], ticker: ['include_unsure', 'kind'], activity: ['member_id', 'ticker']}[type];
  const allowed = new Set([...(type === 'activity' ? [] : ['limit', 'offset']), 'version', ...extra]);
  const input = new URL(req.originalUrl, 'http://local.invalid').searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of input) {
    if (!allowed.has(key) || params.has(key)) throw failure(422);
    params.set(key, value);
  }
  for (const [key, max, fallback] of type === 'activity' ? [] : [['limit', type === 'directory' ? 100 : 500, type === 'ticker' ? 200 : 50], ['offset', Number.MAX_SAFE_INTEGER, 0]]) {
    const value = params.get(key) ?? String(fallback);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max || Number(value) < (key === 'limit' ? 1 : 0)) throw failure(422);
    params.set(key, String(Number(value)));
  }
  if (params.has('sort') && !['name', 'recent', 'trades'].includes(params.get('sort'))) throw failure(422);
  if (params.has('member_id') && (!MEMBER.test(params.get('member_id')) || params.has('ticker'))) throw failure(422);
  const version = params.get('version');
  if ((version !== null && !VERSION.test(version)) || (Number(params.get('offset')) > 0 && version === null)) throw failure(422);
  if (params.has('query')) {
    const value = params.get('query').trim();
    if ([...value].length > 100) throw failure(422);
    params.set('query', value);
  }
  if (params.has('ticker')) {
    const ticker = params.get('ticker').trim().toUpperCase();
    if (!TICKER.test(ticker)) throw failure(422);
    params.set('ticker', ticker);
  }
  if (params.has('kind') && !['buy', 'sell', 'exchange', 'unclear'].includes(params.get('kind'))) throw failure(422);
  if (params.has('include_unsure') && !['true', 'false'].includes(params.get('include_unsure'))) throw failure(422);
  let path = type === 'activity' ? '/activity' : '/members';
  if (type === 'member') {
    if (!MEMBER.test(req.params.id)) throw failure(422);
    path += '/' + encodeURIComponent(req.params.id) + '/trades';
  } else if (type === 'ticker') {
    const ticker = req.params.ticker.trim().toUpperCase();
    if (!TICKER.test(ticker)) throw failure(422);
    path = '/trades/' + encodeURIComponent(ticker);
  }
  return {path, params};
}

// Local transport until coordinator consolidates with server/upstream.cjs.
// One deadline covers auth, fetch AND body reading, including non-cooperative doubles.
async function requestPage({url, authHeaders, fetchImpl, signal}) {
  const headers = await authHeaders(String(url), {signal});
  if (signal.aborted) throw signal.reason;
  const response = await fetchImpl(String(url), {headers, signal});
  const status = response.status;
  if (status < 200 || status >= 300) {
    const error = failure(ERRORS[status] ? status : 502);
    if (status === 409) {
      try {
        const body = await response.json();
        if (typeof body?.snapshot_version === 'string' && VERSION.test(body.snapshot_version)) error.snapshot_version = body.snapshot_version;
      } catch { /* fixed safe error is sufficient */ }
    } else {
      try { await response.body?.cancel(); } catch { /* best effort */ }
    }
    throw error;
  }
  let body;
  try { body = await response.json(); } catch { throw failure(502); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(502);
  return body;
}

function createMemberProxy({baseUrl, authHeaders = async () => ({}), fetchImpl = globalThis.fetch, logger, timeoutMs = 20000} = {}) {
  const router = express.Router();
  const handler = type => async (req, res) => {
    let timer, onClose;
    const controller = new AbortController();
    try {
      const {path, params} = validate(req, type);
      let url;
      try {
        if (!baseUrl) throw Error();
        url = new URL(String(baseUrl).replace(/\/$/, '') + path);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error();
        url.search = params.toString();
      } catch { throw failure(503); }
      const signal = controller.signal;
      let onAbort;
      const cancelled = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, {once:true});
      });
      onClose = () => { if (!res.writableEnded) controller.abort(CLIENT_CLOSED); };
      res.once('close', onClose);
      timer = setTimeout(() => controller.abort(failure(504)), timeoutMs);
      let body;
      try {
        body = await Promise.race([requestPage({url, authHeaders, fetchImpl, signal}), cancelled]);
      } finally { signal.removeEventListener('abort', onAbort); }
      if (type === 'ticker' && body.snapshot_version === null) throw failure(503);
      if (!Array.isArray(body[{directory: 'members', activity: 'recent'}[type] || 'trades'])) throw failure(502);
      if (!res.destroyed) res.json(body);
    } catch (cause) {
      controller.abort(cause);
      if (cause === CLIENT_CLOSED) return; // nobody to answer; not an upstream failure
      // Only locally generated errors may cross the boundary; auth/fetch can contain secrets.
      const error = cause instanceof Error && ERRORS[cause.status] && cause.code === ERRORS[cause.status][0] ? cause : failure(502);
      try { logger?.('member_proxy_error', {status:error.status, code:error.code}); } catch { /* optional sink */ }
      if (!res.destroyed && !res.headersSent) {
        const body = {error:error.status === 404 && type === 'member' ? MEMBER_404 : error.message, code:error.code, retryable:error.retryable};
        if (error.status === 409 && error.snapshot_version) body.snapshot_version = error.snapshot_version;
        res.status(error.status).json(body);
      }
    } finally {
      clearTimeout(timer);
      if (onClose) res.removeListener('close', onClose);
    }
  };
  router.get('/', handler('directory'));
  router.get('/:id/trades', handler('member'));
  return {router, tickerTrades: handler('ticker'), activity: handler('activity')};
}
module.exports = {createMemberProxy, validate, ERRORS};
