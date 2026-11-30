const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const http=require('node:http');
const {spawnSync}=require('node:child_process');
const {createMemberProxy}=require('../server/member-proxy.cjs');
const version='sha256:'+'a'.repeat(64), mid='m_'+'b'.repeat(64);
const page={total:0,returned:0,has_more:false,limit:50,offset:0,predictions_version:'fixture.jsonl',snapshot_version:version,trades:[],members:[]};
async function withProxy(options,run){
 const proxy=createMemberProxy({baseUrl:'http://upstream.test',authHeaders:async()=>({Authorization:'Bearer secret'}),...options});
 const app=express();app.use('/api/members',proxy.router);app.get('/api/trades/:ticker',proxy.tickerTrades);app.get('/api/activity',proxy.activity);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${server.address().port}`;
 try{await run((p,o)=>fetch(base+p,o),base);}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
test('proxy_forwards_validated_member_and_ticker_queries',async()=>{
 const seen=[];
 await withProxy({fetchImpl:async(url,opts)=>{seen.push(String(url));assert.equal(opts.headers.Authorization,'Bearer secret');return Response.json({...page,trades:[{member_id:null,owner:null,ocr:null}]});}},async request=>{
  for(const p of ['/api/members?query=%20Jane%20&limit=10',`/api/members/${mid}/trades?ticker=brk.b&kind=sell`,`/api/trades/nvda?include_unsure=false&offset=1&version=${encodeURIComponent(version)}`,`/api/members/${mid}/trades?kind=unclear`,'/api/trades/NVDA?kind=sell']){
   const res=await request(p);assert.equal(res.status,200);assert.equal(res.headers.get('Authorization'),null);
   const body=await res.json();assert.equal(body.snapshot_version,version);assert.equal(body.trades[0].member_id,null);assert.equal(body.trades[0].ocr,null);
  }
 });
 assert.equal(new URL(seen[0]).searchParams.get('query'),'Jane');
 assert.equal(new URL(seen[0]).searchParams.get('limit'),'10');
 assert.equal(new URL(seen[1]).pathname,`/members/${mid}/trades`);
 assert.equal(new URL(seen[1]).searchParams.get('ticker'),'BRK.B');
 assert.equal(new URL(seen[2]).pathname,'/trades/NVDA');
 assert.equal(new URL(seen[3]).searchParams.get('kind'),'unclear');
 assert.equal(new URL(seen[4]).searchParams.get('kind'),'sell');
});
test('proxy_rejects_duplicate_query_and_invalid_id',async()=>{
 let calls=0;
 await withProxy({fetchImpl:async()=>{calls++;return Response.json(page);}},async request=>{
  for(const p of ['/api/members?limit=1&limit=2','/api/members?limit[]=1','/api/members?x=1','/api/members?offset=1','/api/members?limit=1.5','/api/members?limit=101','/api/members?version=oops','/api/members?query='+'x'.repeat(101),'/api/members/bad/trades','/api/trades/AAPL!?limit=5',`/api/members/${mid}/trades?kind=unknown`,'/api/trades/NVDA?kind=all','/api/trades/NVDA?include_unsure=no'])
   assert.equal((await request(p)).status,422,p);
 });assert.equal(calls,0);
});
test('proxy_preserves_empty_and_conflict',async()=>{
 for(const status of [200,404,409,422,503])await withProxy({fetchImpl:async()=>Response.json(status===200?page:{detail:'token secret <html>',snapshot_version:version},{status})},async request=>{
  const r=await request('/api/members');assert.equal(r.status,status);const b=await r.json();
  if(status===200)assert.deepEqual(b.members,[]);
  else {assert.equal(typeof b.retryable,'boolean');assert.ok(b.code);assert.ok(!JSON.stringify(b).includes('secret'));}
  if(status===409)assert.equal(b.snapshot_version,version);
 });
});
test('proxy_returns_503_without_snapshot',async()=>{
 for(const options of [{baseUrl:undefined},{fetchImpl:async()=>Response.json({...page,snapshot_version:null,predictions_version:null})}])
  await withProxy(options,async request=>assert.equal((await request('/api/trades/NVDA')).status,503));
});
test('proxy_does_not_initialize_database',()=>{
 const script=`require('pg').Pool=class{constructor(){throw Error('database')}};require(${JSON.stringify(require.resolve('../server/member-proxy.cjs'))}).createMemberProxy({});`;
 const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
test('proxy_auth_and_body_read_timeout_are_bounded',async()=>{
 for(const options of [
  {authHeaders:()=>new Promise(()=>{})},
  {fetchImpl:()=>new Promise(()=>{})},
  {fetchImpl:async()=>({status:200,ok:true,json:()=>new Promise(()=>{})})}
 ]) await withProxy({timeoutMs:30,fetchImpl:async()=>Response.json(page),...options},async request=>{
  const r=await request('/api/members');assert.equal(r.status,504);assert.equal((await r.json()).code,'upstream_timeout');
 });
});
test('proxy_malformed_body_is_502',async()=>{
 for(const fetchImpl of [async()=>new Response('<html>secret'),async()=>Response.json(null),async()=>Response.json([]),async()=>Response.json({}),async()=>{throw Error('Bearer secret');}])
  await withProxy({fetchImpl,logger:()=>{throw Error('logger')}},async request=>{
   const r=await request('/api/members');assert.equal(r.status,502);assert.ok(!JSON.stringify(await r.json()).includes('secret'));
  });
});
test('proxy_version_is_opaque',async()=>{
 await withProxy({fetchImpl:async url=>{assert.equal(new URL(url).searchParams.get('version'),version);return Response.json(page);}},async request=>{
  assert.equal((await request('/api/members?offset=50&version='+encodeURIComponent(version))).status,200);
 });
});
test('proxy_aborts_upstream_on_disconnect',async()=>{
 let signal;
 let started;const ready=new Promise(r=>started=r);
 let aborted;const cancelled=new Promise(r=>aborted=r);
 await withProxy({fetchImpl:async(url,opts)=>{signal=opts.signal;signal.addEventListener('abort',aborted,{once:true});started();return new Promise(()=>{});}},async(_,base)=>{
  const req=http.get(base+'/api/members');req.on('error',()=>{});
  await ready;req.destroy();
  await Promise.race([cancelled,new Promise((_,reject)=>setTimeout(()=>reject(Error('not cancelled')),500))]);
  assert.equal(signal.aborted,true);
 });
});
test('proxy_ticker_default_limit_matches_legacy_handler',async()=>{
 const seen=[];
 await withProxy({fetchImpl:async url=>{seen.push(new URL(String(url)));return Response.json({...page});}},async request=>{
  await request('/api/trades/NVDA');await request('/api/members');await request(`/api/members/${mid}/trades`);
 });
 assert.deepEqual(seen.map(u=>u.searchParams.get('limit')),['200','50','50']);
});
test('proxy_ticker_404_message_is_route_specific',async()=>{
 await withProxy({fetchImpl:async()=>new Response('{}',{status:404})},async request=>{
  const t=await (await request('/api/trades/NVDA')).json();
  const m=await (await request(`/api/members/${mid}/trades`)).json();
  assert.doesNotMatch(t.error,/Member/);assert.match(m.error,/Member/);
  assert.equal(t.code,'not_found');
 });
});
test('proxy_client_disconnect_is_not_logged_as_upstream_error',async()=>{
 const logs=[];let started;const ready=new Promise(r=>started=r);let aborted;const done=new Promise(r=>aborted=r);
 await withProxy({logger:(e,d)=>logs.push(d),fetchImpl:async(url,opts)=>{opts.signal.addEventListener('abort',aborted,{once:true});started();return new Promise(()=>{});}},async(_,base)=>{
  const req=http.get(base+'/api/members');req.on('error',()=>{});
  await ready;req.destroy();await done;await new Promise(r=>setImmediate(r));
 });
 assert.equal(logs.some(d=>d.code==='upstream_error'),false);
});
test('proxy_activity_and_sort_are_validated_and_forwarded',async()=>{
 const seen=[];
 await withProxy({fetchImpl:async url=>{seen.push(new URL(String(url)));return Response.json(new URL(String(url)).pathname==='/activity'?{recent:[],monthly:[],snapshot_version:version}:page);}},async request=>{
  assert.equal((await request('/api/activity')).status,200);
  assert.equal((await request(`/api/activity?member_id=${mid}`)).status,200);
  assert.equal((await request('/api/activity?ticker=nvda')).status,200);
  assert.equal((await request('/api/members?sort=trades')).status,200);
  for(const bad of ['/api/activity?limit=5','/api/activity?member_id=x',`/api/activity?member_id=${mid}&ticker=NVDA`,'/api/activity?ticker=bad!','/api/members?sort=bogus'])
   assert.equal((await request(bad)).status,422,bad);
 });
 assert.deepEqual(seen.map(u=>u.pathname+u.search),['/activity?','/activity?member_id='+mid,'/activity?ticker=NVDA','/members?sort=trades&limit=50&offset=0'].map(s=>s.replace(/\?$/,'')));
});
