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

test('search and report run entirely through injected dependencies', async () => {
 const context = require('./fixtures/context.json');
 const runtime = createRuntime({env:{EMBEDDER_URL:'http://embed.test'}, logger:()=>{},
  fetchImpl:async (url, options) => {
   assert.equal(url,'http://embed.test/embed');
   assert.deepEqual(JSON.parse(options.body),{texts:['How did NVIDIA revenue change?'],is_query:true});
   return Response.json({vectors:[[1,2]]});
  }});
 const reports = createReportService({...runtime,pool:{query:async (sql,params)=>{
  if (sql.includes('FROM chunks')) { assert.deepEqual(params,['[1,2]',5,'NVDA']); return {rows:context.results}; }
  if (sql.includes('FROM reports')) return {rows:[{report:{ticker:'NVDA'},data_version:context.data_version}]};
  throw Error('Unexpected database operation');
 }}});
 await withApp(createApp({reports}),async request=>{
  const search=await request('/api/search',post(JSON.stringify({query:context.query})));assert.equal(search.status,200);
  assert.deepEqual(await search.json(),{query:context.query,tickers:['NVDA'],data_version:context.data_version,results:context.results});
  assert.deepEqual(await(await request('/api/report/nvda')).json(),{ticker:'NVDA',data_version:context.data_version});
  // The legacy handlers are gone: /api/ask and /api/trades are only mounted from the live chat and member modules.
  assert.equal((await request('/api/trades/nvda')).status,404);
 });
 await runtime.close();
});

test('report and search failures use the typed error shape (400 bad ticker, 404 unknown, 503 database down)',async()=>{
 const runtime=createRuntime({env:{},logger:()=>{},fetchImpl:async()=>{throw Error('embedder down: postgres://secret');}});
 const reports=createReportService({...runtime,pool:{query:async()=>{throw Error('postgres://secret');}}});
 await withApp(createApp({reports}),async request=>{
  for(const [route,status,code,retryable] of [['/api/report/%24%24%24',400,'invalid_ticker',false],['/api/report/'+'A'.repeat(11),400,'invalid_ticker',false],
   ['/api/report/TSLA',404,'not_found',false],['/api/report/MSFT',503,'unavailable',true]]){
   const response=await request(route);assert.equal(response.status,status,route);const body=await response.json();
   assert.equal(body.code,code);assert.equal(body.retryable,retryable);assert.equal(typeof body.error,'string');assert.doesNotMatch(JSON.stringify(body),/secret/);
   if(status===404)assert.deepEqual(body.tickers,['AAPL','MSFT','NVDA','AMZN','JPM']);
  }
  const search=await request('/api/search',post(JSON.stringify({query:'Microsoft revenue'})));
  assert.equal(search.status,503);assert.deepEqual(await search.json(),{error:'Search is unavailable. Try again.',code:'unavailable',retryable:true});
 });
 await runtime.close();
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
test('one company list (shared/companies.mjs) drives the client picker, report lookup, retrieval scope and Ask scope',()=>{
 const fs=require('node:fs');
 const {TICKERS,TICKERS_SORTED,tickersNamedIn}=require('../shared/companies.mjs');
 const {resolveScope}=require('../server/chat.cjs');const {detectTickers}=require('../server.js');
 assert.deepEqual(TICKERS_SORTED,['AAPL','AMZN','JPM','MSFT','NVDA']);
 // Both server matchers use the same rule: same answer for every phrasing.
 for(const q of ['msft and JP Morgan','Who sold Microsoft stock?',"Apple's margins",'Appleton','Amazonian','NVDA vs nvidia','jpmorgan']){
  assert.deepEqual(detectTickers(q),tickersNamedIn(q),q);assert.deepEqual(resolveScope(q).tickers,tickersNamedIn(q),q);
 }
 for(const t of TICKERS)assert.deepEqual(resolveScope('risks',t).tickers,[t]);
 // No second hard-coded copy of the list anywhere in client or server code.
 const files=['client/features/companies/CompanyPage.jsx','client/components/TradeViz.jsx','server/reports.cjs','server/chat.cjs'];
 for(const file of files){const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  assert.match(source,/shared\/companies\.mjs/,file);assert.doesNotMatch(source,/\[\s*['"]AAPL['"]\s*,/,file);assert.doesNotMatch(source,/AAPL:\s*\[/,file);}
});
test('HEAD on an unknown page gets the HTML 404 like GET',async()=>{
 const fs=require('node:fs'),os=require('node:os');
 const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cg-dist-'));fs.writeFileSync(path.join(dist,'index.html'),'<!doctype html>');
 await withApp(createApp({staticDir:dist}),async request=>{
  const r=await request('/nope',{method:'HEAD',headers:{Accept:'text/html'}});assert.equal(r.status,404);assert.match(r.headers.get('content-type'),/html/);
 });
 fs.rmSync(dist,{recursive:true,force:true});
});
test('X-Served-By names the instance, so replicas are visible behind a load balancer',async()=>{
 await withApp(createApp({instance:'frontend-app-7d9f-abcde'}),async request=>{
  assert.equal((await request('/health')).headers.get('x-served-by'),'frontend-app-7d9f-abcde');
 });
});
test('trust proxy follows TRUST_PROXY: Cloud Run trusts one hop, GKE trusts none',()=>{
 const {trustProxyFromEnv}=require('../server/app.cjs');
 assert.equal(trustProxyFromEnv({}),1);
 assert.equal(trustProxyFromEnv({TRUST_PROXY:''}),1);
 assert.equal(trustProxyFromEnv({TRUST_PROXY:'0'}),0);
 assert.equal(trustProxyFromEnv({TRUST_PROXY:'2'}),2);
 assert.equal(trustProxyFromEnv({TRUST_PROXY:'-1'}),1);
 assert.equal(trustProxyFromEnv({TRUST_PROXY:'yes'}),1);
 assert.equal(createApp().get('trust proxy'),1);
 assert.equal(createApp({trustProxy:0}).get('trust proxy'),0);
});
