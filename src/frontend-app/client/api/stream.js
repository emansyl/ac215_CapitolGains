import {ApiError} from './http';
const invalid=()=>new ApiError(0,'invalid_stream','The answer stream was invalid.');
const bytes=text=>new TextEncoder().encode(text).length;
function validate(event,data){
 if(!data||typeof data!=='object'||Array.isArray(data))return false;
 switch(event){
 case 'status':return ['retrieving','generating'].includes(data.stage);
 case 'context':return typeof data.query==='string'&&Array.isArray(data.tickers)&&data.tickers.every(t=>typeof t==='string')&&Array.isArray(data.results)&&data.results.every(s=>s&&typeof s==='object'&&typeof s.content==='string')&&(data.facts==null||typeof data.facts==='string')&&(data.trade_summary==null||typeof data.trade_summary==='string')&&(data.data_version==null||typeof data.data_version==='string');
 case 'delta':return typeof data.text==='string';
 case 'done':return typeof data.answer==='string'&&typeof data.cached==='boolean';
 case 'error':return typeof data.code==='string'&&typeof data.message==='string'&&typeof data.retryable==='boolean';
 default:return false;
 }
}
export async function streamAnswer(input,{signal,onEvent=()=>{}}={}){
 const controller=new AbortController();const abort=()=>controller.abort(signal?.reason);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 let reader,terminal=false,context=false,started=false,generating=false,total=0,buffer='';
 const timeout=setTimeout(()=>controller.abort(new ApiError(0,'interrupted','Connection interrupted. Partial answer shown.')),150000);
 function consume(frame){
  if(bytes(frame)>1048576)throw invalid();
  let event='message';const data=[];
  for(const line of frame.split(/\r?\n/)){if(line.startsWith(':')||!line)continue;const i=line.indexOf(':');const field=i<0?line:line.slice(0,i);let value=i<0?'':line.slice(i+1);if(value.startsWith(' '))value=value.slice(1);if(field==='event')event=value;if(field==='data')data.push(value);}
  if(!data.length)return;
  if(terminal)throw invalid();let payload;try{payload=JSON.parse(data.join('\n'));}catch{throw invalid();}
  if(!validate(event,payload))throw invalid();
  if(!started&&!(event==='status'&&payload.stage==='retrieving'))throw invalid();
  if(event==='status'){
   if(payload.stage==='retrieving'){if(started)throw invalid();started=true;}
   else {if(!context||generating)throw invalid();generating=true;}
  }
  if(event==='context'){if(context||generating)throw invalid();context=true;}
  if(event==='delta'){if(!context||!generating)throw invalid();total+=bytes(payload.text);if(total>65536)throw invalid();}
  if(event==='done'){if(!context||!generating||bytes(payload.answer)>65536)throw invalid();terminal=true;}
  if(event==='error')terminal=true;
  onEvent(event,payload);
 }
 try{
  const response=await fetch('/api/ask/stream',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json',Accept:'text/event-stream'},body:JSON.stringify(input)});
  if(!response.ok){let data;try{data=await response.json();}catch{}const retryAfter=Number(response.headers.get('retry-after'));throw new ApiError(response.status,data?.code||'http_error',data?.error||`Request failed (${response.status}).`,{...data,...(retryAfter>0?{retry_after:retryAfter}:{})});}
  if(!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type')||'')||!response.body)throw invalid();
  reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});
  while(true){const {done,value}=await reader.read();if(controller.signal.aborted)throw controller.signal.reason;buffer+=done?decoder.decode():decoder.decode(value,{stream:true});let match;while((match=/\r?\n\r?\n/.exec(buffer))){consume(buffer.slice(0,match.index));buffer=buffer.slice(match.index+match[0].length);}if(bytes(buffer)>1048576)throw invalid();if(done)break;}
  if(!terminal||buffer.trim())throw new ApiError(0,'interrupted','Connection interrupted. Partial answer shown.');
 }catch(error){if(controller.signal.aborted)throw controller.signal.reason;if(error instanceof ApiError)throw error;throw new ApiError(0,'interrupted','Connection interrupted. Partial answer shown.');}
 finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort);await reader?.cancel().catch(()=>{});reader?.releaseLock();controller.abort();}
}
