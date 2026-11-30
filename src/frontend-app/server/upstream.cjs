'use strict';
function serviceError(code, message, status = 502, retryable = true) {
 return Object.assign(new Error(message), {code, status, retryable});
}
function withDeadline(parentSignal, timeoutMs) {
 const controller = new AbortController();
 const abort = () => controller.abort(parentSignal.reason);
 if (parentSignal?.aborted) abort(); else parentSignal?.addEventListener('abort', abort, {once:true});
 const timer = setTimeout(() => controller.abort(serviceError('timeout', 'The request timed out.', 504)), timeoutMs);
 return {signal:controller.signal, dispose() {clearTimeout(timer);parentSignal?.removeEventListener('abort', abort);}};
}
function bindResponseAbort(res, parentSignal) {
 const controller = new AbortController();
 const abort = () => controller.abort(parentSignal.reason);
 const close = () => {if (!res.writableEnded) controller.abort(serviceError('cancelled','The connection closed.',499,false));};
 if (parentSignal?.aborted) abort(); else parentSignal?.addEventListener('abort',abort,{once:true});
 res.on('close',close);
 return {signal:controller.signal,dispose(){res.removeListener('close',close);parentSignal?.removeEventListener('abort',abort);}};
}
// Race even injected dependencies that neglect their signal. Real transports also receive it.
async function abortable(operation, signal) {
 signal?.throwIfAborted();
 if (!signal) return operation();
 let abort;
 try {return await Promise.race([Promise.resolve().then(operation),new Promise((_,reject)=>{
  abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
 })]);} finally {signal.removeEventListener('abort',abort);}
}
async function requestJson(url,{fetchImpl=globalThis.fetch,authHeaders=async()=>({}),signal,timeoutMs=20000,...options}={}) {
 const deadline=withDeadline(signal,timeoutMs);
 try {
  const headers=await abortable(()=>authHeaders(url,{signal:deadline.signal}),deadline.signal);
  const response=await abortable(()=>fetchImpl(url,{...options,headers:{...headers,...options.headers},signal:deadline.signal}),deadline.signal);
  if(!response.ok){void response.body?.cancel().catch(()=>{});throw serviceError('upstream_error','An upstream service is unavailable.');}
  const body=await abortable(()=>response.json(),deadline.signal);
  if(!body || typeof body!=='object'||Array.isArray(body))throw serviceError('upstream_error','Invalid upstream response.');
  return body;
 } catch(error) {
  if(deadline.signal.aborted)throw deadline.signal.reason;
  if(error.code==='upstream_error')throw error;
  throw serviceError('upstream_error','An upstream service is unavailable.');
 } finally {deadline.dispose();}
}
module.exports={serviceError,withDeadline,bindResponseAbort,abortable,requestJson};
