const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {createApp} = require('../server/app.cjs');
const {createSiteAuth,createSessionCodec,makeConfig,safeNext,SESSION_SECONDS} = require('../server/site-auth.cjs');
const PASSWORD = 'fixture-only-long-password';
const CONFIG = makeConfig(PASSWORD);
const env = extra => ({SITE_AUTH_CONFIG:JSON.stringify(CONFIG),...extra});
async function withApp(auth,run,options={}) {
 const app = createApp({siteAuth:auth,...options});
 const server = app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 const base = `http://127.0.0.1:${server.address().port}`;
 const request = (route,options={}) => fetch(base+route,{...options,redirect:'manual',headers:{'X-Forwarded-Proto':'https',...options.headers}});
 try { await run(request,base); } finally { await new Promise(r=>server.close(r)); }
}
const login = (base,password=PASSWORD,next='/members',headers={}) => ({method:'POST',headers:{Origin:base.replace('http:','https:'),'Content-Type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams({password,next})});
const cookieOf = response => response.headers.get('set-cookie').split(';')[0];

test('auth configuration is optional locally, required in deployment, and fails closed when malformed',()=>{
 assert.equal(createSiteAuth({env:{}}).enabled,false);
 for(const config of [{SITE_AUTH_REQUIRED:'1'},{SITE_AUTH_CONFIG:'{'},{SITE_AUTH_CONFIG:'null'},{SITE_AUTH_CONFIG:'{}'},env({SITE_AUTH_REQUIRED:'1',SITE_AUTH_ALLOW_HTTP:'1'}),env({K_SERVICE:'frontend',SITE_AUTH_ALLOW_HTTP:'1'}),env({KUBERNETES_SERVICE_HOST:'cluster',SITE_AUTH_ALLOW_HTTP:'1'})]) assert.throws(()=>createSiteAuth({env:config}));
 for(const password of ['',123,'short','a'.repeat(257)]) assert.throws(()=>makeConfig(password));
 assert(!JSON.stringify(CONFIG).includes(PASSWORD));
 assert.notEqual(makeConfig(PASSWORD).passwordHash,CONFIG.passwordHash);
});

test('signed sessions expire and are invalidated by signing-key or password changes',()=>{
 let time=1000000;
 const codec=createSessionCodec(CONFIG,()=>time), token=codec.issueToken();
 assert(codec.validToken(token));
 assert.notEqual(token,codec.issueToken());
 for(const bad of [null,'','invalid',token+'x','x'.repeat(2050),token.replace(/^./,token[0]==='A'?'B':'A')]) assert.equal(codec.validToken(bad),false);
 assert.equal(createSessionCodec({...CONFIG,sessionSecret:'b'.repeat(64)},()=>time).validToken(token),false);
 assert.equal(createSessionCodec({...CONFIG,passwordHash:makeConfig('another-fixture-password').passwordHash},()=>time).validToken(token),false);
 for(const seconds of [0,-1,SESSION_SECONDS+1,1.5]) assert.throws(()=>codec.issueToken(seconds));
 time+=(SESSION_SECONDS+1)*1000;
 assert.equal(codec.validToken(token),false);
});

test('only liveness and the login page are public; API denials never invoke upstream handlers',async()=>{
 let called=0;
 await withApp(createSiteAuth({env:env()}),async request=>{
  assert.equal((await request('/health')).status,200);
  const page=await request('/');assert.equal(page.status,200);assert.match(await page.text(),/type="password"/);
  assert.equal((await request('/auth/style.css')).status,200);
  for(const route of ['/api/health','/api/report/MSFT','/api/config','/api/openapi.json','/api/members','/api/unknown','/api']) {
   const r=await request(route);assert.equal(r.status,401,route);assert.equal((await r.json()).code,'authentication_required');assert.match(r.headers.get('cache-control'),/no-store/);
  }
  for(const route of ['/api/ask','/api/ask/stream','/api/search']) assert.equal((await request(route,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"query":"test"}'})).status,401);
  const deep=await request('/companies/MSFT?tab=trades');assert.equal(deep.status,303);assert.match(deep.headers.get('location'),/^\/login\?next=/);
  assert.equal(called,0);
 },{reports:{getReport(){called++;},search(){called++;}},chat:{ask(){called++;},stream(){called++;}},health:{handler(){called++;}}});
});

test('correct password sets a secure host-only cookie accepted across replicas',async()=>{
 let cookie;
 await withApp(createSiteAuth({env:env()}),async(request,base)=>{
  const wrong=await request('/auth/login',login(base,'wrong'));assert.equal(wrong.status,401);assert.equal(wrong.headers.get('set-cookie'),null);
  const r=await request('/auth/login',login(base));assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/members');
  const header=r.headers.get('set-cookie');assert.match(header,/^__Host-capitolgains_session=/);assert.match(header,/HttpOnly/);assert.match(header,/Secure/);assert.match(header,/SameSite=Lax/);assert.match(header,/Path=\//);assert.match(header,/Max-Age=28800/);assert.doesNotMatch(header,/Domain=/i);
  cookie=cookieOf(r);
  const config=await request('/api/config',{headers:{Cookie:cookie}});assert.equal(config.status,200);assert.equal((await config.json()).auth_enabled,true);
  assert.equal((await request('/login',{headers:{Cookie:cookie}})).status,303);
 });
 await withApp(createSiteAuth({env:env()}),async request=>assert.equal((await request('/api/config',{headers:{Cookie:cookie}})).status,200));
});

test('login/logout reject cross-origin or missing origins, and secure login rejects plain HTTP',async()=>{
 await withApp(createSiteAuth({env:env()}),async(request,base)=>{
  for(const origin of ['https://evil.test','null','not a URL','']) {
   assert.equal((await request('/auth/login',login(base,PASSWORD,'/members',{Origin:origin}))).status,403);
   assert.equal((await request('/auth/logout',{method:'POST',headers:{Origin:origin}})).status,403);
  }
  const plain=await request('/auth/login',login(base,PASSWORD,'/members',{'X-Forwarded-Proto':'http',Origin:base}));assert.equal(plain.status,426);assert.equal(plain.headers.get('set-cookie'),null);
  const insecurePage=await request('/',{headers:{'X-Forwarded-Proto':'http'}});assert.doesNotMatch(await insecurePage.text(),/type="password"/);
  const r=await request('/auth/logout',{method:'POST',headers:{Origin:base.replace('http:','https:')}});assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');assert.match(r.headers.get('set-cookie'),/Max-Age=0/);
 });
});

test('local HTTP sessions require explicit opt-in',async()=>{
 await withApp(createSiteAuth({env:env({SITE_AUTH_ALLOW_HTTP:'1'})}),async(request,base)=>{
  const r=await request('/auth/login',login(base,PASSWORD,'/members',{'X-Forwarded-Proto':'http',Origin:base}));assert.equal(r.status,303);assert.match(r.headers.get('set-cookie'),/^capitolgains_session=/);assert.doesNotMatch(r.headers.get('set-cookie'),/; Secure/);
 });
});

test('redirect destinations cannot leave the app or inject HTML into the login page',async()=>{
 for(const bad of ['https://evil.test','//evil.test','/\\evil.test','/\t/evil.test','/\r\nevil','/auth/logout','/login','a'.repeat(2100),null]) assert.equal(safeNext(bad),'/members');
 assert.equal(safeNext('/companies/MSFT?tab=trades'),'/companies/MSFT?tab=trades');
 await withApp(createSiteAuth({env:env()}),async(request,base)=>{
  const page=await request('/login?next='+encodeURIComponent('/companies/\"><script>alert(1)</script>'));assert.doesNotMatch(await page.text(),/<script>/);
  const r=await request('/auth/login',login(base,PASSWORD,'//evil.test'));assert.equal(r.headers.get('location'),'/members');
 });
});

test('password bodies are bounded and errors never echo credentials',async()=>{
 await withApp(createSiteAuth({env:env()}),async(request,base)=>{
  const invalid=await request('/auth/login',{method:'POST',headers:{Origin:base.replace('http:','https:'),'Content-Type':'application/json'},body:'{"password":123}'});assert.equal(invalid.status,401);
  const missing=await request('/auth/login',{method:'POST',headers:{Origin:base.replace('http:','https:')}});assert.equal(missing.status,401);
  const tooLong=await request('/auth/login',login(base,'x'.repeat(257)));assert.equal(tooLong.status,401);
  const huge=await request('/auth/login',login(base,PASSWORD.repeat(200)));assert.equal(huge.status,413);assert.doesNotMatch(await huge.text(),new RegExp(PASSWORD));
  const malformed=await request('/auth/login',{method:'POST',headers:{Origin:base.replace('http:','https:'),'Content-Type':'application/json'},body:'{'});assert.equal(malformed.status,400);
 });
});

test('login attempts are limited per client and windows reset',async()=>{
 let time=1000000;
 await withApp(createSiteAuth({env:env(),now:()=>time}),async(request,base)=>{
  for(let i=0;i<5;i++) assert.equal((await request('/auth/login',login(base,'wrong'))).status,401);
  const denied=await request('/auth/login',login(base));assert.equal(denied.status,429);assert.equal(denied.headers.get('retry-after'),'60');
  time+=60001;assert.equal((await request('/auth/login',login(base))).status,303);
 });
});

test('aggregate login limit bounds password hashing even across many source IPs',async()=>{
 await withApp(createSiteAuth({env:env()}),async(request,base)=>{
  for(let i=0;i<30;i++) assert.equal((await request('/auth/login',login(base,'wrong','/members',{'X-Forwarded-For':`192.0.2.${i+1}`}))).status,401);
  assert.equal((await request('/auth/login',login(base,PASSWORD,'/members',{'X-Forwarded-For':'192.0.2.99'}))).status,429);
 });
});

test('authenticated assets are private and CLI sessions use the same validation',async()=>{
 const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cg-auth-'));
 fs.mkdirSync(path.join(dist,'assets'));fs.writeFileSync(path.join(dist,'assets','app.js'),'test');
 fs.writeFileSync(path.join(dist,'index.html'),'<div id="root"></div>');
 const auth=createSiteAuth({env:env()});
 try {
  await withApp(auth,async request=>{
   const r=await request('/assets/app.js',{headers:{Authorization:'Bearer '+auth.issueToken(600)}});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');
   for(const route of ['/companies/MSFT','/api/openapi.json']) {
    const page=await request(route,{headers:{Accept:'text/html',Authorization:'Bearer '+auth.issueToken(600)}});assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'private, no-store');
   }
   assert.equal((await request('/api/config',{headers:{Authorization:'Bearer invalid'}})).status,401);
  },{staticDir:dist,openapi:{openapi:'3.1.0'}});
  const helper=path.resolve(__dirname,'../scripts/site-auth-config.cjs');
  const cli=spawnSync(process.execPath,[helper,'token'],{input:JSON.stringify(CONFIG),encoding:'utf8',cwd:os.tmpdir()});assert.equal(cli.status,0,cli.stderr);assert(auth.validToken(cli.stdout));
  const invalid=spawnSync(process.execPath,[helper,'wrong'],{input:'',encoding:'utf8'});assert.equal(invalid.status,1);
 } finally {fs.rmSync(dist,{recursive:true,force:true});}
});

test('deployment smoke script exercises protected routes using a short-lived session',async()=>{
 const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cg-auth-smoke-'));
 fs.mkdirSync(path.join(dist,'assets'));fs.writeFileSync(path.join(dist,'assets','app.js'),'test');
 fs.writeFileSync(path.join(dist,'index.html'),'<!doctype html><div id="root"></div><script src="/assets/app.js"></script>');
 const siteAuth=createSiteAuth({env:env()}), router=require('express').Router();
 let reports=0,members=0;
 router.get('/',(_req,res)=>{members++;res.json({members:[]});});
 try {
  await withApp(siteAuth,async(_request,base)=>{
   const result=await new Promise((resolve,reject)=>{
    const child=spawn('bash',[path.resolve(__dirname,'../scripts/live-smoke.sh'),base],{env:{...process.env,SITE_AUTH_TOKEN:siteAuth.issueToken(600),SMOKE_ATTEMPTS:'1',SMOKE_TIMEOUT:'2'}});
    let output='';const timer=setTimeout(()=>child.kill(),15000);
    child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);
    child.once('error',reject);child.once('close',code=>{clearTimeout(timer);resolve({code,output});});
   });
   assert.equal(result.code,0,result.output);assert.equal(reports,1);assert.equal(members,1);
  },{staticDir:dist,members:{router},reports:{getReport(req,res){reports++;res.json({ticker:req.params.ticker,kpis:[]});}},health:{handler(_req,res){res.json({version:'ci',status:'ok',upstreams:{}});}}});
 } finally {fs.rmSync(dist,{recursive:true,force:true});}
});
