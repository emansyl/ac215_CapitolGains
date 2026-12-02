export class ApiError extends Error {
  constructor(status, code, message, details = {}) { super(message); this.name='ApiError'; Object.assign(this,{status,code,details}); }
}
export function safeExternalUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  try { const u=new URL(value); return ['http:','https:'].includes(u.protocol) ? u.href : null; } catch { return null; }
}
// JSON requests time out (a hung upstream must end in an error with Try again, not an endless spinner).
// 30 s covers a Cloud Run cold start of the API itself; the server's own upstream deadline is 20 s.
export const REQUEST_TIMEOUT_MS=30000;
export async function getJson(path, {signal, timeoutMs=REQUEST_TIMEOUT_MS} = {}) {
  const timeout=new AbortController();
  const timer=setTimeout(()=>timeout.abort(new ApiError(0,'timeout','The request timed out. Try again.')),timeoutMs);
  const combined=signal?AbortSignal.any([signal,timeout.signal]):timeout.signal;
  try {
    let response;
    try { response=await fetch(path,{signal:combined,headers:{Accept:'application/json'}}); }
    catch (error) { if(timeout.signal.aborted&&!signal?.aborted) throw timeout.signal.reason; if(signal?.aborted) throw error; throw new ApiError(0,'network','Could not reach the server. Check your connection and try again.'); }
    let body; try {body=await response.json();} catch {
      if(timeout.signal.aborted&&!signal?.aborted) throw timeout.signal.reason;
      throw new ApiError(response.status,'invalid_response',`Request failed (${response.status}).`);
    }
    // Only objects are valid API bodies; null, arrays or scalars would crash the views that read them.
    const object=body&&typeof body==='object'&&!Array.isArray(body);
    if(!response.ok) throw new ApiError(response.status,object?body.code:'http_error',(object&&typeof body.error==='string'&&body.error)||`Request failed (${response.status}).`,object?body:{});
    if(!object) throw new ApiError(response.status,'invalid_response','The server returned an unexpected response.');
    return body;
  } finally { clearTimeout(timer); }
}
