const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {requestJson,withDeadline,bindResponseAbort}=require('../server/upstream.cjs');const {createAnswerCache}=require('../server/answer-cache.cjs');
test('timeout covers auth and stalled body',async()=>{
 for(const phase of ['auth','body'])await assert.rejects(requestJson('http://fake',{timeoutMs:15,authHeaders:phase==='auth'?()=>new Promise(()=>{}):async()=>({}),fetchImpl:async()=>({ok:true,json:()=>new Promise(()=>{})})}),{code:'timeout'});
});
test('safe HTTP and shape errors',async()=>{
 for(const response of [{ok:false,status:401},{ok:true,json:async()=>null},{ok:true,json:async()=>[]}])await assert.rejects(requestJson('http://fake',{fetchImpl:async()=>response}),{code:'upstream_error'});
 assert.deepEqual(await requestJson('http://fake',{fetchImpl:async()=>({ok:true,json:async()=>({ok:1})})}),{ok:1});
});
test('only premature response close aborts; dispose removes listeners',()=>{
 const res=new EventEmitter();res.writableEnded=true;const b=bindResponseAbort(res);res.emit('close');assert.equal(b.signal.aborted,false);res.writableEnded=false;res.emit('close');assert.equal(b.signal.aborted,true);b.dispose();assert.equal(res.listenerCount('close'),0);
 const parent=new AbortController();const d=withDeadline(parent.signal,100);parent.abort();assert.equal(d.signal.aborted,true);d.dispose();
});
test('cache schema shared, retries initialization, bounds queries',async()=>{
 let schemas=0,fail=true;const rows=new Map();const pool={query:async({text,values,query_timeout})=>{assert.equal(query_timeout,5000);if(text.startsWith('CREATE')){schemas++;if(fail)throw Error('offline');}if(text.startsWith('SELECT'))return {rows:rows.has(values[0])?[{answer:rows.get(values[0])}]:[]};if(text.startsWith('INSERT'))rows.set(values[0],values[2]);return {rows:[]};}};
 const a=createAnswerCache({pool}),b=createAnswerCache({pool});await assert.rejects(a.get('x'));fail=false;await Promise.all([a.set('x','answer'),b.get('y')]);assert.equal(await b.get('x'),'answer');assert.equal(schemas,2);
});
