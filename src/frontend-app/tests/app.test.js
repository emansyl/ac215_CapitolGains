const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createApp}=require('../server/app.cjs');
const {createRuntime}=require('../server/runtime.cjs');
const {createReportService}=require('../server/reports.cjs');
async function withApp(app,run){
 const server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 try{await run((route,options)=>fetch(`http://127.0.0.1:${server.address().port}${route}`,options));}
 finally{await new Promise(r=>server.close(r));}
}
const post=body=>({method:'POST',headers:{'Content-Type':'application/json'},body});
test('createApp_isolated_instances_and_health',async()=>{
 const apps=['first','second'].map(value=>createApp({reports:{getReport(req,res){res.json({value});}}}));
 for(let i=0;i<apps.length;i++) await withApp(apps[i],async request=>{
  assert.deepEqual(await(await request('/health')).json(),{status:'ok'});
  assert.deepEqual(await(await request('/api/report/NVDA')).json(),{value:['first','second'][i]});
 });
});
test('facade import has no pool, filesystem, logging or listening side effects',()=>{
 const script=`const fs=require('node:fs'),pg=require(${JSON.stringify(require.resolve('pg'))}),net=require('node:net');
 for(const key of ['mkdirSync','appendFileSync']) fs[key]=()=>{throw Error(key)};
 pg.Pool=class{constructor(){throw Error('pool')}};
 net.Server.prototype.listen=()=>{throw Error('listen')};
 console.log=()=>{throw Error('log')};
 const facade=require(${JSON.stringify(path.resolve(__dirname,'../server.js'))});
 if(facade.cleanQuery(' hello ')!=='hello')throw Error('helper');void facade.app;`;
 const result=spawnSync(process.execPath,['-e',script],{cwd:require('node:os').tmpdir(),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('unknown_api_is_json_404',async()=>{
 await withApp(createApp({}),async request=>{
  const response=await request('/api/unknown');assert.equal(response.status,404);
  assert.equal((await response.json()).code,'not_found');
 });
});
test('unexpected_errors_are_json even when logger fails',async()=>{
 await withApp(createApp({reports:{getReport:async()=>{throw Error('postgres://secret')}},logger:()=>{throw Error('sink')}}),async request=>{
  const response=await request('/api/report/NVDA');assert.equal(response.status,500);
  assert.deepEqual(await response.json(),{error:'Internal server error.',code:'internal_error',retryable:true});
 });
});
test('malformed and oversized JSON use bounded JSON errors',async()=>{
 await withApp(createApp({}),async request=>{
  for(const [body,status,code]of [['{',400,'invalid_json'],[JSON.stringify({query:'x'.repeat(17000)}),413,'body_too_large']]){
   const response=await request('/api/ask',post(body));assert.equal(response.status,status);assert.equal((await response.json()).code,code);
  }
 });
});
test('report service uses injected database and retains report statuses',async()=>{
 const runtime=createRuntime({env:{},logger:()=>{},fetchImpl:async()=>{throw Error('unexpected network')}});
 const reports=createReportService({...runtime,pool:{query:async()=>({rows:[{report:{company:'NVIDIA'},data_version:'fixture'}]})}});
 await withApp(createApp({reports}),async request=>{
  assert.deepEqual(await(await request('/api/report/nvda')).json(),{company:'NVIDIA',data_version:'fixture'});
  assert.equal((await request('/api/report/TSLA')).status,404);
 });await runtime.close();
});
test('spa_deep_links_return_html_but_api_and_assets_do_not',async()=>{
 const fs=require('node:fs'),os=require('node:os');
 const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cg-dist-'));
 fs.mkdirSync(path.join(dist,'assets'));
 fs.writeFileSync(path.join(dist,'index.html'),'<!doctype html><div id="root"></div>');
 fs.writeFileSync(path.join(dist,'assets','app-abc123.js'),'console.log(1)');
 const html={headers:{Accept:'text/html'}};
 await withApp(createApp({staticDir:dist}),async request=>{
  for(const route of ['/','/members','/members/m_'+'a'.repeat(64),'/companies/NVDA?tab=trades','/members/']){
   const r=await request(route,html);assert.equal(r.status,200,route);assert.match(await r.text(),/<!doctype html/i);
   assert.equal(r.headers.get('cache-control'),'no-cache');
  }
  const asset=await request('/assets/app-abc123.js');assert.equal(asset.status,200);
  assert.match(asset.headers.get('cache-control'),/immutable/);
  const missing=await request('/assets/missing.js',html);assert.equal(missing.status,404);assert.doesNotMatch(await missing.text(),/<div id="root">/);
  const api=await request('/api/unknown',html);assert.equal(api.status,404);assert.equal((await api.json()).code,'not_found');
  const unknownPage=await request('/nope/deeper',html);assert.equal(unknownPage.status,404);assert.match(await unknownPage.text(),/id="root"/);
  const unknownJson=await request('/nope');assert.equal(unknownJson.status,404);assert.equal((await unknownJson.json()).code,'not_found');
  assert.equal((await request('/index.html',html)).headers.get('cache-control'),'no-cache');
 });
 fs.rmSync(dist,{recursive:true,force:true});
});
test('api_config_exposes_only_injected_demo_flag',async()=>{
 await withApp(createApp({}),async request=>assert.deepEqual(await(await request('/api/config')).json(),{demo_data:false}));
 await withApp(createApp({publicConfig:{demo_data:true,secret:'x'}}),async request=>assert.deepEqual(await(await request('/api/config')).json(),{demo_data:true}));
});
test('app_composes_member_and_stream_routes',async()=>{
 const {createMemberProxy}=require('../server/member-proxy.cjs');
 const {createChatService,createChatHandlers}=require('../server/chat.cjs');
 const version='sha256:'+'b'.repeat(64);const seen=[];
 const members=createMemberProxy({baseUrl:'http://trades.test',fetchImpl:async url=>{seen.push(String(url));
  return Response.json(String(url).includes('/members')?{members:[],total:0,returned:0,has_more:false,limit:50,offset:0,predictions_version:'gs://x',snapshot_version:version}
   :{ticker:'NVDA',count:0,trades:[],total:0,returned:0,has_more:false,limit:200,offset:0,predictions_version:'gs://x',snapshot_version:version});}});
 const context=require('./fixtures/context.json');
 const service=createChatService({retrieve:async()=>context.results,factsForTickers:async()=>({facts:context.facts,summary:context.trade_summary}),
  cache:{get:async()=>null,set:async()=>{}},generate:async(prompt,{onDelta})=>{await onDelta('Synthetic ');await onDelta('answer [1]');return 'Synthetic answer [1]';}});
 const chat=createChatHandlers({service});
 await withApp(createApp({chat,members}),async request=>{
  const dir=await request('/api/members?query=smith');assert.equal(dir.status,200);assert.equal((await dir.json()).snapshot_version,version);
  assert.equal((await request('/api/trades/nvda')).status,200);
  assert.deepEqual(seen,['http://trades.test/members?query=smith&limit=50&offset=0','http://trades.test/trades/NVDA?limit=200&offset=0']);
  const stream=await request('/api/ask/stream',post(JSON.stringify({query:'How did NVIDIA revenue change?',ticker:'NVDA'})));
  assert.match(stream.headers.get('content-type'),/text\/event-stream/);
  const events=[...(await stream.text()).matchAll(/^event: (\w+)$/gm)].map(m=>m[1]);
  assert.deepEqual(events,['status','context','status','delta','delta','done']);
 });
});

test('legacy search, ask and ticker trades run entirely through injected dependencies', async () => {
 const context = require('./fixtures/context.json');
 const runtime = createRuntime({env:{EMBEDDER_URL:'http://embed.test',LLM_URL:'http://llm.test',TRADE_API_URL:'http://trades.test'}, logger:()=>{},
  fetchImpl:async (url, options) => {
   if (url==='http://embed.test/embed') {
    assert.deepEqual(JSON.parse(options.body),{texts:['How did NVIDIA revenue change?'],is_query:true});
    return Response.json({vectors:[[1,2]]});
   }
   if (url==='http://llm.test/api/chat') return Response.json({message:{content:'**Synthetic answer** [1]'}});
   if (url==='http://trades.test/trades/NVDA?limit=200') return Response.json({ticker:'NVDA',count:0,predictions_version:'fixture',trades:[]});
   throw Error(`Unexpected URL: ${url}`);
  }});
 const reports = createReportService({...runtime,pool:{query:async (sql,params)=>{
  if (sql.includes('FROM chunks')) { assert.deepEqual(params,['[1,2]',5,'NVDA']); return {rows:context.results}; }
  if (sql.includes('FROM reports')) return {rows:[{facts:context.facts,trades:'',data_version:context.data_version}]};
  if (sql.includes('CREATE TABLE') || sql.includes('SELECT answer') || sql.includes('INSERT INTO answers')) return {rows:[]};
  throw Error('Unexpected database operation');
 }}});
 await withApp(createApp({reports,chat:reports.legacyChat,members:reports.legacyMembers}),async request=>{
  const body=post(JSON.stringify({query:context.query}));
  const search=await request('/api/search',body);assert.equal(search.status,200);
  assert.deepEqual(await search.json(),{query:context.query,tickers:['NVDA'],data_version:context.data_version,results:context.results});
  const ask=await request('/api/ask',body);assert.equal(ask.status,200);
  assert.deepEqual(await ask.json(),{...context,answer:'Synthetic answer [1]',cached:false});
  assert.deepEqual(await(await request('/api/trades/nvda')).json(),{ticker:'NVDA',count:0,predictions_version:'fixture',trades:[]});
 });
 await runtime.close();
});

test('legacy ask preserves retrieved context when generation fails',async()=>{
 const context=require('./fixtures/context.json');
 const runtime=createRuntime({env:{},logger:()=>{},fetchImpl:async url=>{
  if(url.endsWith('/embed'))return Response.json({vectors:[[1]]});
  throw Error('model unavailable');
 }});
 const reports=createReportService({...runtime,pool:{query:async sql=>({rows:sql.includes('FROM chunks')?context.results:sql.includes('FROM reports')?[{facts:context.facts}]:[]})}});
 await withApp(createApp({reports,chat:reports.legacyChat}),async request=>{
  const response=await request('/api/ask',post(JSON.stringify({query:context.query})));
  assert.equal(response.status,200);
  const body=await response.json();assert.equal(body.answer,null);assert.deepEqual(body.results,context.results);assert.equal(body.facts,context.facts);assert.match(body.error,/unavailable/);
 });await runtime.close();
});

test('runtime lazily owns one bounded pool and closes it once',()=>{
 const script=`const assert=require('node:assert/strict'),pg=require(${JSON.stringify(require.resolve('pg'))});
 let created=0,ended=0,listener;pg.Pool=class{
 constructor(options){created++;assert.equal(options.max,10);assert.equal(options.connectionTimeoutMillis,5000);assert.equal(options.query_timeout,10000);}
 on(event,fn){assert.equal(event,'error');listener=fn;}
 async query(){return{rows:[{ok:true}]};}async end(){ended++;}};
 const {createRuntime}=require(${JSON.stringify(path.resolve(__dirname,'../server/runtime.cjs'))});
 (async()=>{const events=[],runtime=createRuntime({env:{},logger:event=>events.push(event)});
 assert.equal(created,0);await runtime.pool.query('one');await runtime.pool.query('two');assert.equal(created,1);
 listener(Error('postgres://secret'));assert.deepEqual(events,['database_pool_error']);
 await runtime.close();await runtime.close();assert.equal(ended,1);await assert.rejects(runtime.pool.query('three'),/closed/);})();`;
 const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
test('client company picker matches server report and Ask scope',()=>{
 const fs=require('node:fs');
 const page=fs.readFileSync(path.join(__dirname,'../client/features/companies/CompanyPage.jsx'),'utf8');
 const client=JSON.parse(page.match(/export const companies=(\[[^\]]*\])/)[1].replace(/'/g,'"'));
 const chat=fs.readFileSync(path.join(__dirname,'../server/chat.cjs'),'utf8');
 const aliases=Object.keys(eval('('+chat.match(/const ALIASES=(\{[^;]*\});/)[1]+')'));
 const reports=fs.readFileSync(path.join(__dirname,'../server/reports.cjs'),'utf8');
 const names=Object.keys(eval('('+reports.match(/const COMPANY_NAMES = (\{[^;]*\});/)[1]+')'));
 assert.deepEqual([...client].sort(),[...aliases].sort());
 assert.deepEqual([...client].sort(),[...names].sort());
});
test('HEAD on an unknown page gets the HTML 404 like GET',async()=>{
 const fs=require('node:fs'),os=require('node:os');
 const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cg-dist-'));fs.writeFileSync(path.join(dist,'index.html'),'<!doctype html>');
 await withApp(createApp({staticDir:dist}),async request=>{
  const r=await request('/nope',{method:'HEAD',headers:{Accept:'text/html'}});assert.equal(r.status,404);assert.match(r.headers.get('content-type'),/html/);
 });
 fs.rmSync(dist,{recursive:true,force:true});
});
