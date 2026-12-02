// Own resources per runtime, never at module import or factory construction.
const path = require('node:path');
// The one place the model name is set (env OLLAMA_MODEL): the LLM request, the answer-cache key and the cached row
// all read runtime.config.model.
const DEFAULT_MODEL = 'gemma3:1b';
function safeLogger(sink = () => {}) {
 return (event, fields) => { try { sink(event, fields); } catch {} };
}
function createRuntime({env = process.env, fetchImpl = globalThis.fetch, logger} = {}) {
 const config = {embedderUrl: env.EMBEDDER_URL || 'http://model-deploy:8000',
  llmUrl: env.LLM_URL || 'http://llm:8080', tradeApiUrl: env.TRADE_API_URL || '', model: env.OLLAMA_MODEL || DEFAULT_MODEL};
 const connectionString = env.DATABASE_URL;
 const useAuth = env.USE_GCP_AUTH === '1';
 const log = safeLogger(logger || ((event, fields) => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '../logs');
  const line = `${new Date().toISOString()} frontend-app ${event} ${JSON.stringify(fields || {})}`;
  console.log(line);
  fs.mkdirSync(dir, {recursive:true});
  fs.appendFileSync(path.join(dir, 'frontend-app.log'), line + '\n');
 }));
 let realPool, closed = false;
 const pool = {
  query(...args) {
   if (closed) return Promise.reject(new Error('Runtime closed'));
   if (!realPool) {
    const {Pool} = require('pg');
    realPool = new Pool({connectionString, max:10, connectionTimeoutMillis:5000,
     statement_timeout:10000, query_timeout:10000});
    realPool.on('error', () => log('database_pool_error'));
   }
   return realPool.query(...args);
  },
 };
 async function authHeaders(url, {signal} = {}) {
  if (!useAuth) return {};
  const audience = new URL(url).origin;
  const response = await fetchImpl(
   `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(audience)}`,
   {headers:{'Metadata-Flavor':'Google'}, signal:signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('Identity service unavailable');
  return {Authorization:`Bearer ${await response.text()}`};
 }
 let closing;
 function close() {
  closed = true;
  return closing ||= Promise.resolve(realPool?.end());
 }
 return {pool, fetchImpl, authHeaders, logger:log, config, close};
}
module.exports = {createRuntime, safeLogger, DEFAULT_MODEL};
