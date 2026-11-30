const {test}=require('node:test');const assert=require('node:assert/strict');
const {readOllama}=require('../server/ollama-stream.cjs');
function body(chunks,onCancel=()=>{}) {return new ReadableStream({start(c){for(const chunk of chunks)c.enqueue(chunk);c.close();},cancel:onCancel});}
const frame=(text,done=false)=>JSON.stringify({message:{content:text},done});
test('every byte boundary preserves UTF-8, CRLF, terminal content and final line',async()=>{
 const bytes=Buffer.from(frame(' **café 😀')+'\r\n'+frame(' last** ',true));
 for(let i=1;i<bytes.length;i++){const deltas=[];assert.equal(await readOllama(body([bytes.subarray(0,i),bytes.subarray(i)]),{onDelta:async s=>deltas.push(s)}),' **café 😀 last** ');assert.deepEqual(deltas,[' **café 😀',' last** ']);}
});
test('reject malformed, error, shapes, empty, missing done and byte limits',async()=>{
 for(const raw of ['{oops}\n','{"error":"secret"}\n',JSON.stringify({message:{content:1},done:true}),frame(''),frame('',true),frame('x')])await assert.rejects(readOllama(body([Buffer.from(raw)])),{code:'generation_failed'});
 await assert.rejects(readOllama(body([Buffer.from(frame('abc',true))]),{maxLineBytes:10}),{code:'generation_failed'});
 await assert.rejects(readOllama(body([Buffer.from(frame('😀',true))]),{maxOutputBytes:3}),{code:'generation_failed'});
 await assert.rejects(readOllama(body([Buffer.from([0xff])])),{code:'generation_failed'});
});
test('onDelta is awaited; abort cancels reader and releases lock',async()=>{
 let release;const gate=new Promise(r=>release=r);let calls=0;
 const promise=readOllama(body([Buffer.from(frame('a')+'\n'+frame('b',true))]),{onDelta:async()=>{calls++;if(calls===1)await gate;}});
 await new Promise(r=>setImmediate(r));assert.equal(calls,1);release();assert.equal(await promise,'ab');
 let cancelled=false;const stream=new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;}});const ac=new AbortController();const pending=readOllama(stream,{signal:ac.signal});ac.abort();await assert.rejects(pending);assert.equal(cancelled,true);assert.equal(stream.locked,false);
});
test('idle read deadline terminates stalled body',async()=>{
 const stream=new ReadableStream({pull(){return new Promise(()=>{});}});await assert.rejects(readOllama(stream,{idleMs:10}),{code:'timeout'});assert.equal(stream.locked,false);
});
module.exports={frame,body};
