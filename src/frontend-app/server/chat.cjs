'use strict';
const {buildPrompt,answerKey}=require('./reports.cjs');
const {serviceError,withDeadline,abortable}=require('./upstream.cjs');
const DEFAULT_LIMITS={requestMs:120000,generationMs:90000,idleMs:30000,cacheMs:5000,heartbeatMs:10000,maxLineBytes:256*1024,maxOutputBytes:64*1024};
const ALIASES={AAPL:['apple'],MSFT:['microsoft'],NVDA:['nvidia'],AMZN:['amazon'],JPM:['jpmorgan','jp morgan']};
function validateAskInput(body) {
 if(!body||typeof body!=='object'||Array.isArray(body)||![Object.prototype,null].includes(Object.getPrototypeOf(body))||typeof body.query!=='string'||!body.query.trim()||(body.ticker!==undefined&&typeof body.ticker!=='string'))throw serviceError('invalid_input','Enter a question and a valid ticker.',400,false);
 return {query:body.query.trim().slice(0,500),...(body.ticker===undefined?{}:{ticker:body.ticker.trim().toUpperCase()})};
}
function resolveScope(query,ticker) {
 const unsupported=()=>{throw serviceError('unsupported_scope','This question names a company outside the supported sources.',422,false);};
 if(ticker!==undefined&&!Object.hasOwn(ALIASES,ticker))unsupported();
 if(/\b(?:tesla|tsla)\b/i.test(query))unsupported();
 for(const match of query.matchAll(/\$([A-Za-z][A-Za-z0-9.-]*)/g))if(!Object.hasOwn(ALIASES,match[1].toUpperCase()))unsupported();
 const tickers=Object.entries(ALIASES).filter(([symbol,names])=>[symbol,...names].some(name=>new RegExp(`\\b${name}\\b`,'i').test(query))).map(([symbol])=>symbol);
 return {tickers:tickers.length?tickers:ticker?[ticker]:[]};
}
function createChatService({retrieve,factsForTickers,cache,generate,fetchImpl=globalThis.fetch,authHeaders=async()=>({}),llmUrl,model='gemma3:1b',logger=()=>{},limits={}}) {
 const bounds={...DEFAULT_LIMITS,...limits};
 const log=event=>{try{logger(event);}catch{}};
 async function optionalCache(method,args,signal) {
  const deadline=withDeadline(signal,bounds.cacheMs);
  try {return await abortable(()=>cache?.[method](...args,{signal:deadline.signal}),deadline.signal);}catch(error){signal?.throwIfAborted();log(`answer_cache_${method}_failed`);return null;}finally{deadline.dispose();}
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
  const prompt=buildPrompt(context.query,context.results,context.facts),key=answerKey(prompt);
  const cached=await optionalCache('get',[key],signal);
  if(typeof cached==='string'&&cached.trim()){await abortable(()=>onDelta(cached),signal);return {answer:cached,cached:true};}
  const deadline=withDeadline(signal,bounds.generationMs);
  try {
   const raw=await abortable(()=>generate(prompt,{signal:deadline.signal,onDelta}),deadline.signal);
   if(typeof raw!=='string'||Buffer.byteLength(raw)>bounds.maxOutputBytes)throw serviceError('generation_failed','Invalid model output.');
   const answer=raw.replace(/\*\*/g,'').trim();
   if(!answer)throw serviceError('generation_failed','The model returned an empty answer.');
   signal?.throwIfAborted();await optionalCache('set',[key,answer],signal);signal?.throwIfAborted();return {answer,cached:false};
  }finally{deadline.dispose();}
 }
 return {prepare,answer};
}
module.exports={createChatService,validateAskInput,resolveScope,DEFAULT_LIMITS};
