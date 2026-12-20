'use strict';
const {buildPrompt,answerKey}=require('./reports.cjs');
const {serviceError,withDeadline,abortable,bindResponseAbort}=require('./upstream.cjs');
const {applyAnswerGuardrails,isAdviceQuestion}=require('./guardrails.cjs');
const {DEFAULT_MODEL}=require('./runtime.cjs');
const DEFAULT_LIMITS={requestMs:120000,generationMs:90000,idleMs:30000,cacheMs:5000,heartbeatMs:10000,maxLineBytes:256*1024,maxOutputBytes:64*1024};
// The supported companies and the matching rule come from shared/companies.mjs (also used by the client).
const {isSupportedTicker,tickersNamedIn}=require('../shared/companies.mjs');
function validateAskInput(body) {
 if(!body||typeof body!=='object'||Array.isArray(body)||![Object.prototype,null].includes(Object.getPrototypeOf(body))||typeof body.query!=='string'||!body.query.trim()||(body.ticker!==undefined&&typeof body.ticker!=='string'))throw serviceError('invalid_input','Enter a question and a valid ticker.',400,false);
 return {query:body.query.trim().slice(0,500),...(body.ticker===undefined?{}:{ticker:body.ticker.trim().toUpperCase()})};
}
function resolveScope(query,ticker) {
 const unsupported=()=>{throw serviceError('unsupported_scope','This question names a company outside the supported sources.',422,false);};
 if(ticker!==undefined&&!isSupportedTicker(ticker))unsupported();
 if(/\b(?:tesla|tsla)\b/i.test(query))unsupported();
 for(const match of query.matchAll(/\$([A-Za-z][A-Za-z0-9.-]*)/g))if(!isSupportedTicker(match[1]))unsupported();
 const tickers=tickersNamedIn(query);
 return {tickers:tickers.length?tickers:ticker?[ticker]:[]};
}
function createChatService({retrieve,factsForTickers,cache,generate,fetchImpl=globalThis.fetch,authHeaders=async()=>({}),llmUrl,model=DEFAULT_MODEL,logger=()=>{},limits={}}) {
 const bounds={...DEFAULT_LIMITS,...limits};
 if(!generate)generate=async(prompt,{signal,onDelta})=>{
  const {readOllama}=require('./ollama-stream.cjs');
  const auth=withDeadline(signal,5000);
  let headers;
  try{headers=await abortable(()=>authHeaders(llmUrl,{signal:auth.signal}),auth.signal);}finally{auth.dispose();}
  const response=await abortable(()=>fetchImpl(`${llmUrl}/api/chat`,{
   method:'POST',signal,headers:{...headers,'Content-Type':'application/json'},
   body:JSON.stringify({model,stream:true,options:{temperature:0,seed:215,num_predict:512},messages:[{role:'user',content:prompt}]})
  }),signal);
  if(!response.ok){void response.body?.cancel().catch(()=>{});throw serviceError('generation_failed','The answer model is unavailable.');}
  return readOllama(response.body,{signal,onDelta,idleMs:bounds.idleMs,maxLineBytes:bounds.maxLineBytes,maxOutputBytes:bounds.maxOutputBytes});
 };
 const log=event=>{try{logger(event);}catch{}};
 async function optionalCache(method,args,signal) {
  const deadline=withDeadline(signal,bounds.cacheMs);
  try {return await abortable(()=>cache?.[method](...args,{signal:deadline.signal}),deadline.signal);}catch(_error){signal?.throwIfAborted();log(`answer_cache_${method}_failed`);return null;}finally{deadline.dispose();}
 }
 async function prepare(input,{signal}={}) {
  const {query,ticker}=validateAskInput(input);const {tickers}=resolveScope(query,ticker);
  const results=await abortable(()=>retrieve(query,tickers,{signal}),signal);
  const {facts=null,summary=null}=await abortable(()=>factsForTickers(query,tickers,{signal}),signal);
  signal?.throwIfAborted();
  return {query,tickers,data_version:results[0]?.data_version??null,model,facts,trade_summary:summary,results};
 }
 async function answer(context,{signal,onDelta=async()=>{}}={}) {
  signal?.throwIfAborted();
  if(!context.results.length&&!context.facts)throw Object.assign(serviceError('no_sources','No supporting sources found.',422,false),{context});
  // Trade counts, names and amount ranges already come from the records. For factual lookup questions,
  // serve that summary before consulting the model or its cache, including on the streaming route.
  const lookup=/\bwho\b|\bwhich\s+(?:(?:house|congressional)\s+)?members?\b|\bhow\s+(?:many|much)\b/i.test(context.query);
  const explanation=/\b(?:why|explain|risks?|revenue|profit|margin|earnings)\b/i.test(context.query);
  if(context.trade_summary&&lookup&&!explanation&&!isAdviceQuestion(context.query)) {
   const answer=`${context.trade_summary} [F]`;
   await abortable(()=>onDelta(answer),signal);
   return {answer,cached:false};
  }
  const prompt=buildPrompt(context.query,context.results,context.facts),key=answerKey(prompt,model);
  const cached=await optionalCache('get',[key],signal);
  // Guardrails run on every answer served (fresh or cached); the cache keeps the raw model text.
  const guard=raw=>applyAnswerGuardrails({answer:raw,query:context.query,results:context.results,facts:context.facts,tradeSummary:context.trade_summary}).answer;
  if(typeof cached==='string'&&cached.trim()){await abortable(()=>onDelta(cached),signal);return {answer:guard(cached),cached:true};}
  const deadline=withDeadline(signal,bounds.generationMs);
  try {
   const raw=await abortable(()=>generate(prompt,{signal:deadline.signal,onDelta}),deadline.signal);
   if(typeof raw!=='string'||Buffer.byteLength(raw)>bounds.maxOutputBytes)throw serviceError('generation_failed','Invalid model output.');
   const answer=raw.replace(/\*\*/g,'').trim();
   if(!answer)throw serviceError('generation_failed','The model returned an empty answer.');
   signal?.throwIfAborted();await optionalCache('set',[key,answer],signal);signal?.throwIfAborted();return {answer:guard(answer),cached:false};
  }finally{deadline.dispose();}
 }
 return {prepare,answer};
}

function publicError(error) {
 const known=['invalid_input','unsupported_scope','no_sources','timeout','generation_failed','upstream_error'];
 if(known.includes(error?.code))return {code:error.code,message:error.message,retryable:error.retryable};
 return {code:'upstream_error',message:'The answer service is unavailable.',retryable:true};
}
function createChatHandlers({service,limits={}}) {
 const bounds={...DEFAULT_LIMITS,...limits};
 function validate(req,res){try{const input=validateAskInput(req.body);resolveScope(input.query,input.ticker);return input;}catch(error){const e=publicError(error);res.status(error.status||400).json({error:e.message,code:e.code,retryable:e.retryable});return null;}}
 function lifecycle(res){const deadline=withDeadline(undefined,bounds.requestMs);const connection=bindResponseAbort(res);const controller=new AbortController();const abort=()=>controller.abort(connection.signal.aborted?connection.signal.reason:deadline.signal.reason);connection.signal.addEventListener('abort',abort);deadline.signal.addEventListener('abort',abort);return {signal:controller.signal,connection:connection.signal,dispose(){deadline.dispose();connection.dispose();connection.signal.removeEventListener('abort',abort);deadline.signal.removeEventListener('abort',abort);}};}
 async function ask(req,res){
  const input=validate(req,res);if(!input)return;
  const life=lifecycle(res);let context;
  try{context=await service.prepare(input,{signal:life.signal});const result=await service.answer(context,{signal:life.signal});if(!life.connection.aborted)res.json({...context,...result});}
  catch(error){if(!life.connection.aborted){const e=publicError(error);if(context)res.json({...context,answer:null,error:e.message,code:e.code,retryable:e.retryable});else res.status(error.status||502).json({error:e.message,code:e.code,retryable:e.retryable});}}
  finally{life.dispose();}
 }
 async function stream(req,res){
  const input=validate(req,res);if(!input)return;
  const life=lifecycle(res);let heartbeat,terminal=false;const waiters=new Set();
  async function drain(){
   if(!res.writableNeedDrain)return;
   await new Promise((resolve,reject)=>{
    // Waiters are tracked so a stream that exits by another path (e.g. a generation deadline) releases them.
    const release=()=>{cleanup();reject(serviceError('cancelled','The stream ended.',499,false));};
    const cleanup=()=>{waiters.delete(release);res.removeListener('drain',ready);res.removeListener('error',failed);life.signal.removeEventListener('abort',aborted);};
    waiters.add(release);
    const ready=()=>{cleanup();resolve();},failed=()=>{cleanup();reject(serviceError('cancelled','The connection closed.',499,false));},aborted=()=>{cleanup();reject(life.signal.reason);};
    res.once('drain',ready);res.once('error',failed);life.signal.addEventListener('abort',aborted,{once:true});if(life.signal.aborted)aborted();
   });
  }
  const encode=(event,data)=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  async function send(event,data){life.signal.throwIfAborted();await drain();life.signal.throwIfAborted();if(!res.write(encode(event,data)))await drain();}
  try{
   res.set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':req.siteAuthenticated?'private, no-store, no-transform':'no-cache, no-transform','X-Accel-Buffering':'no'});res.flushHeaders();
   heartbeat=setInterval(()=>{if(!life.signal.aborted&&!res.writableNeedDrain&&!res.writableEnded)res.write(': keepalive\n\n');},bounds.heartbeatMs);
   await send('status',{stage:'retrieving'});
   const context=await abortable(()=>service.prepare(input,{signal:life.signal}),life.signal);await send('context',context);
   if(!context.results.length&&!context.facts)throw serviceError('no_sources','No supporting sources found.',422,false);
   await send('status',{stage:'generating'});
   const result=await abortable(()=>service.answer(context,{signal:life.signal,onDelta:text=>send('delta',{text})}),life.signal);
   // Once done is accepted into the response buffer it is authoritative: end without waiting for drain.
   life.signal.throwIfAborted();await drain();life.signal.throwIfAborted();terminal=true;res.write(encode('done',result));res.end();
  }catch(error){
   if(!terminal&&!life.connection.aborted&&!res.destroyed&&!res.writableEnded){terminal=true;res.end(encode('error',publicError(error)));}
  }finally{clearInterval(heartbeat);for(const release of [...waiters])release();life.dispose();}
 }
 return {ask,stream};
}
module.exports={createChatService,createChatHandlers,validateAskInput,resolveScope,DEFAULT_LIMITS};
