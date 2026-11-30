'use strict';
const {serviceError,withDeadline,abortable}=require('./upstream.cjs');
async function readOllama(body,{signal,maxLineBytes=256*1024,maxOutputBytes=64*1024,idleMs=30000,onDelta=async()=>{}}={}) {
 const fail=()=>serviceError('generation_failed','The answer stream was interrupted or invalid.');
 if(!body?.getReader)throw fail();
 const reader=body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let remainder='',lineBytes=0,output='',outputBytes=0,done=false;
 async function line(text) {
  if(!text.trim())return;
  let value;try{value=JSON.parse(text);}catch{throw fail();}
  if(!value||typeof value!=='object'||Array.isArray(value)||value.error!==undefined||!value.message||typeof value.message.content!=='string'||(value.done!==undefined&&typeof value.done!=='boolean'))throw fail();
  const content=value.message.content;
  outputBytes+=Buffer.byteLength(content);
  if(outputBytes>maxOutputBytes)throw fail();
  output+=content;
  if(content)await abortable(()=>onDelta(content),signal);
  if(value.done===true)done=true;
 }
 try {
  while(!done) {
   const idle=withDeadline(signal,idleMs);let chunk;
   try{chunk=await abortable(()=>reader.read(),idle.signal);}finally{idle.dispose();}
   if(chunk.done){remainder+=decoder.decode();if(remainder)await line(remainder);break;}
   const bytes=chunk.value;
   // Bound each wire line before decoding; never retain an unbounded upstream chunk.
   let start=0;
   for(let i=0;i<bytes.length;i++) {
    if(bytes[i]!==10)continue;
    lineBytes+=i-start;
    if(lineBytes>maxLineBytes)throw fail();
    remainder+=decoder.decode(bytes.subarray(start,i+1),{stream:true});
    await line(remainder);remainder='';lineBytes=0;start=i+1;
    if(done)break;
   }
   if(!done){lineBytes+=bytes.length-start;if(lineBytes>maxLineBytes)throw fail();remainder+=decoder.decode(bytes.subarray(start),{stream:true});}
  }
  signal?.throwIfAborted();
  if(!done||!output.replace(/\*\*/g,'').trim())throw fail();
  return output;
 }catch(error){if(signal?.aborted)throw signal.reason;if(error.code==='timeout'||error.code==='generation_failed')throw error;throw fail();}
 finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
module.exports={readOllama};
