const {test}=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const express=require('express');const {once}=require('node:events');
const {createChatService,createChatHandlers}=require('../server/chat.cjs');
const {requestJson}=require('../server/upstream.cjs');
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const frame=(text,done=false)=>JSON.stringify({message:{content:text},done})+'\n';
function events(text){return text.split('\n\n').filter(x=>x.startsWith('event:')).map(x=>{const [event,data]=x.split('\n');return {event:event.slice(7),data:JSON.parse(data.slice(6))};});}
async function listen(t,handler){const s=http.createServer(handler);s.listen(0,'127.0.0.1');await once(s,'listening');t.after(()=>{s.closeAllConnections();s.close();});return `http://127.0.0.1:${s.address().port}`;}
async function harness(t,options={},limits={}){
 const service=createChatService({retrieve:async()=>[{doc_type:'10-K',source:'filing',content:'Evidence',data_version:'v1'}],factsForTickers:async()=>({facts:null,summary:null}),generate:async(_,{onDelta})=>{await onDelta(' **first');await onDelta(' last** ');return ' **first last** ';},...options,limits});
 const app=express();app.use(express.json());const handlers=createChatHandlers({service,limits});app.post('/ask',handlers.ask);app.post('/stream',handlers.stream);return {url:await listen(t,app),service};
}
const post=(url,body={query:'Apple'})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
test('documented event order, authoritative done, JSON parity and normal POST close',async t=>{
 const {url}=await harness(t);const response=await post(url+'/stream');assert.match(response.headers.get('content-type'),/text\/event-stream/);assert.equal(response.headers.get('x-accel-buffering'),'no');
 const es=events(await response.text());assert.deepEqual(es.map(e=>e.event),['status','context','status','delta','delta','done']);assert.deepEqual(es[0].data,{stage:'retrieving'});assert.deepEqual(es[2].data,{stage:'generating'});assert.deepEqual(es.at(-1).data,{answer:'first last',cached:false});
 const json=await(await post(url+'/ask')).json();assert.deepEqual(json,{...es[1].data,...es.at(-1).data});
});
test('invalid input remains HTTP JSON before dependencies',async t=>{
 const {url}=await harness(t,{retrieve:async()=>assert.fail()});for(const [body,status]of [[{query:[]},400],[{query:'Tesla',ticker:'AAPL'},422]]){const r=await post(url+'/stream',body);assert.equal(r.status,status);assert.match(r.headers.get('content-type'),/application\/json/);}
});
test('context arrives before generation; cached one delta then done',async t=>{
 const gate=defer(),began=defer();const {url}=await harness(t,{generate:async(_,{onDelta})=>{began.resolve();await gate.promise;await onDelta('text');return 'text';}});
 const r=await post(url+'/stream');const reader=r.body.getReader();const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/event: context/);await began.promise;gate.resolve();while(!(await reader.read()).done){}
 const cached=await harness(t,{cache:{get:async()=> 'stored',set:async()=>assert.fail()},generate:async()=>assert.fail()});const es=events(await(await post(cached.url+'/stream')).text());assert.deepEqual(es.slice(-2),[{event:'delta',data:{text:'stored'}},{event:'done',data:{answer:'stored',cached:true}}]);
});
test('partial EOF/error never caches and has one terminal error; JSON retains context',async t=>{
 for(const raw of [frame('partial'),frame('partial')+'{"error":"private token"}\n']){
 let writes=0;const upstream=await listen(t,(_,res)=>{res.end(raw);});const {url}=await harness(t,{generate:undefined,llmUrl:upstream,cache:{get:async()=>null,set:async()=>{writes++;}}});
 const es=events(await(await post(url+'/stream')).text());assert.deepEqual(es.filter(e=>['done','error'].includes(e.event)).map(e=>e.event),['error']);assert.equal(es.find(e=>e.event==='delta').data.text,'partial');assert.equal(writes,0);
 const json=await(await post(url+'/ask')).json();assert.equal(json.answer,null);assert.equal(json.results.length,1);assert.ok(json.error);assert.equal(JSON.stringify(es).includes('private token'),false);
 }
});
test('no sources context then nonretryable error without generating',async t=>{
 const {url}=await harness(t,{retrieve:async()=>[],generate:async()=>assert.fail()});const es=events(await(await post(url+'/stream')).text());assert.deepEqual(es.map(e=>e.event),['status','context','error']);assert.equal(es[2].data.code,'no_sources');assert.equal(es[2].data.retryable,false);
});
test('real socket disconnect aborts upstream while waiting for headers',async t=>{
 const started=defer(),closed=defer();const upstream=await listen(t,(req,res)=>{res.on('close',()=>closed.resolve());started.resolve();});
 const {url}=await harness(t,{generate:undefined,llmUrl:upstream},{heartbeatMs:5});const r=await post(url+'/stream');await started.promise;await r.body.cancel();await Promise.race([closed.promise,new Promise((_,reject)=>{const id=setTimeout(()=>reject(Error('upstream not closed')),1000);closed.promise.then(()=>clearTimeout(id));})]);
});
test('deadline aborts stalled headers and body; timeout is terminal',async t=>{
 for(const mode of ['headers','body']){const closed=defer();const upstream=await listen(t,(_,res)=>{res.on('close',()=>closed.resolve());if(mode==='body'){res.writeHead(200);res.write(frame('partial'));}});const {url}=await harness(t,{generate:undefined,llmUrl:upstream},{requestMs:50,generationMs:100,idleMs:100});const es=events(await(await post(url+'/stream')).text());assert.equal(es.at(-1).event,'error');assert.equal(es.at(-1).data.code,'timeout');await closed.promise;}
});
test('slow socket reader bounds production and cancellation clears response listeners and heartbeat',async t=>{
 const reached=defer(),aborted=defer();let produced=0,maxBuffered=0,response,baselineClose,baselineError,lateWrites=0,finished=false;
 const service=createChatService({retrieve:async()=>[{doc_type:'10-K',source:'filing',content:'Evidence'}],factsForTickers:async()=>({}),limits:{maxOutputBytes:64*1024},generate:async(_,{signal,onDelta})=>{
  signal.addEventListener('abort',()=>aborted.resolve(),{once:true});
  // This injected producer deliberately exceeds model output limits, isolating transport flow control.
  for(let i=0;i<10000;i++){signal.throwIfAborted();produced++;await onDelta('x'.repeat(32768));maxBuffered=Math.max(maxBuffered,response.writableLength);if(produced===200)reached.resolve('unbounded');}
  return 'complete';
 }});
 const handlers=createChatHandlers({service,limits:{requestMs:2000,heartbeatMs:2}});const app=express();app.use(express.json());app.post('/stream',(req,res)=>{response=res;baselineClose=res.listenerCount('close');baselineError=res.listenerCount('error');const write=res.write.bind(res);res.write=(...args)=>{if(finished)lateWrites++;return write(...args);};handlers.stream(req,res).finally(()=>{finished=true;});});const url=await listen(t,app);
 const client=http.request(url+'/stream',{method:'POST',headers:{'Content-Type':'application/json'}},res=>{res.pause();reached.resolve('paused');});client.end(JSON.stringify({query:'Apple'}));client.on('error',()=>{});await reached.promise;
 // A blocked socket eventually fills the OS send buffer; wait for that observable state, not a timing guess.
 await new Promise((resolve,reject)=>{const until=Date.now()+1500;function check(){if(response.writableNeedDrain&&produced<200)return resolve();if(Date.now()>until)return reject(Error(`not bounded: ${produced}`));setImmediate(check);}check();});
 client.destroy();await aborted.promise;await new Promise(r=>setImmediate(r));assert.ok(produced<200);assert.ok(maxBuffered<=65536);assert.equal(response.listenerCount('close'),baselineClose);assert.equal(response.listenerCount('error'),baselineError);
 await new Promise(r=>setTimeout(r,12));assert.equal(lateWrites,0);
});
test('disconnect during body prevents late cache writes; production request options are bounded',async t=>{
 const started=defer(),closed=defer();let writes=0;
 const upstream=await listen(t,(req,res)=>{let raw='';req.on('data',b=>raw+=b);req.on('end',()=>{const body=JSON.parse(raw);assert.equal(body.stream,true);assert.equal(body.model,'gemma3:1b');assert.deepEqual(body.options,{temperature:0,seed:215,num_predict:512});res.write(frame('partial'));started.resolve();});res.on('close',()=>closed.resolve());});
 const {url}=await harness(t,{generate:undefined,llmUrl:upstream,cache:{get:async()=>null,set:async()=>{writes++;}}});const r=await post(url+'/stream');await started.promise;await r.body.cancel();await closed.promise;assert.equal(writes,0);
});
test('done accepted into a blocked writer cannot be followed by error',async()=>{
 const {EventEmitter}=require('node:events');const res=new EventEmitter();let wire='';res.writableEnded=false;res.destroyed=false;res.writableNeedDrain=false;res.set=()=>res;res.flushHeaders=()=>{};res.write=text=>{wire+=text;if(text.startsWith('event: done')){res.writableNeedDrain=true;return false;}return true;};res.end=text=>{wire+=text||'';res.writableEnded=true;};
 const handlers=createChatHandlers({service:{prepare:async()=>({results:[{}],facts:null}),answer:async()=>({answer:'complete',cached:false})},limits:{requestMs:15}});
 await handlers.stream({body:{query:'Apple'}},res);assert.deepEqual(events(wire).filter(e=>['done','error'].includes(e.event)).map(e=>e.event),['done']);assert.equal(res.writableEnded,true);assert.equal(res.listenerCount('drain'),0);
});
test('generation deadline during blocked delta releases outstanding drain listeners',async()=>{
 const {EventEmitter}=require('node:events');const res=new EventEmitter();res.writableEnded=false;res.destroyed=false;res.writableNeedDrain=false;res.set=()=>res;res.flushHeaders=()=>{};res.write=text=>{if(text.startsWith('event: delta')){res.writableNeedDrain=true;return false;}return true;};res.end=()=>{res.writableEnded=true;};
 const service=createChatService({retrieve:async()=>[{}],factsForTickers:async()=>({}),generate:async(_,{onDelta})=>{await onDelta('partial');return 'complete';},limits:{generationMs:10}});
 await createChatHandlers({service,limits:{requestMs:500}}).stream({body:{query:'Apple'}},res);assert.equal(res.listenerCount('drain'),0);assert.equal(res.listenerCount('close'),0);
});
