const {test}=require('node:test');const assert=require('node:assert/strict');
const {createChatService,validateAskInput,resolveScope}=require('../server/chat.cjs');
const source={content:'Evidence',source:'filing',doc_type:'10-K',ticker:'AAPL',data_version:'v1'};
function service(overrides={}){return createChatService({retrieve:async()=>[source],factsForTickers:async()=>({facts:null,summary:null}),generate:async()=> ' **Complete** [1] ',...overrides});}
test('invalid input never touches dependencies',async()=>{
 for(const body of [null,[],{},{query:{}},{query:[]},{query:null},{query:' '},{query:'ok',ticker:[]}])assert.throws(()=>validateAskInput(body),{status:400});
 let calls=0;const s=service({retrieve:async()=>{calls++;return [];}});await assert.rejects(s.prepare({query:{}}),{status:400});assert.equal(calls,0);assert.equal(validateAskInput({query:'x'.repeat(600)}).query.length,500);
});
test('scope alias boundaries and unsupported comparisons',()=>{
 assert.deepEqual(resolveScope('Appleton'),{tickers:[]});assert.deepEqual(resolveScope('msft and JP Morgan','AAPL'),{tickers:['MSFT','JPM']});assert.deepEqual(resolveScope('What Are The Risks','AAPL'),{tickers:['AAPL']});
 for(const q of ['$TSLA','Compare Apple and Tesla','TSLA'])assert.throws(()=>resolveScope(q,'AAPL'),{status:422,code:'unsupported_scope'});assert.throws(()=>resolveScope('revenue','FOO'),{status:422});
});
test('no evidence skips model/cache; facts alone valid',async()=>{
 const forbidden=()=>assert.fail('must not run');const s=service({retrieve:async()=>[],generate:forbidden,cache:{get:forbidden,set:forbidden}});const c=await s.prepare({query:'question'});await assert.rejects(s.answer(c),e=>e.code==='no_sources'&&!e.retryable&&e.context===c);
 const f=service({retrieve:async()=>[],factsForTickers:async()=>({facts:'Revenue 10',summary:null})});assert.equal((await f.answer(await f.prepare({query:'Apple'}))).answer,"The sources don't answer this."); // its only citation, [1], names no passage: unsupported, dropped by the guardrail
});
test('cache failures preserve answer; cache hit skips model',async()=>{
 for(const fail of ['get','set']){const s=service({cache:{get:async()=>{if(fail==='get')throw Error('db');return null;},set:async()=>{if(fail==='set')throw Error('db');}}});assert.deepEqual(await s.answer(await s.prepare({query:'Apple'})),{answer:'Complete [1]',cached:false});}
 const s=service({cache:{get:async()=> 'Stored',set:async()=>assert.fail()},generate:async()=>assert.fail()});const chunks=[];assert.deepEqual(await s.answer(await s.prepare({query:'Apple'}),{onDelta:async x=>chunks.push(x)}),{answer:'Stored',cached:true});assert.deepEqual(chunks,['Stored']);
});
test('aborted generation never caches',async()=>{
 const ac=new AbortController();let writes=0;const s=service({generate:async()=>{ac.abort();return 'complete';},cache:{get:async()=>null,set:async()=>{writes++;}}});await assert.rejects(s.answer(await s.prepare({query:'Apple'}),{signal:ac.signal}));assert.equal(writes,0);
});
