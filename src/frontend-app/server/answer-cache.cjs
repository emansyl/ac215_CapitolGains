'use strict';
const {withDeadline,abortable}=require('./upstream.cjs');
const {DEFAULT_MODEL}=require('./runtime.cjs');
const schemas=new WeakMap();
function createAnswerCache({pool,model=DEFAULT_MODEL}) {
 async function query(text,values,signal) {
  const deadline=withDeadline(signal,5000);
  try {return await abortable(()=>pool.query({text,values,query_timeout:5000}),deadline.signal);}finally{deadline.dispose();}
 }
 async function initialize(signal) {
  if(!schemas.has(pool)) {
   const pending=query('CREATE TABLE IF NOT EXISTS answers (prompt_sha256 TEXT PRIMARY KEY, model TEXT, answer TEXT, created_at TIMESTAMPTZ DEFAULT now())',[],signal);
   schemas.set(pool,pending);pending.catch(()=>{if(schemas.get(pool)===pending)schemas.delete(pool);});
  }
  await abortable(()=>schemas.get(pool),signal);
 }
 return {
  async get(key,{signal}={}){await initialize(signal);signal?.throwIfAborted();const {rows}=await query('SELECT answer FROM answers WHERE prompt_sha256 = $1',[key],signal);return typeof rows[0]?.answer==='string'&&rows[0].answer.trim()?rows[0].answer:null;},
  async set(key,answer,{signal}={}){if(typeof answer!=='string'||!answer.trim())return;await initialize(signal);signal?.throwIfAborted();await query('INSERT INTO answers (prompt_sha256, model, answer) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',[key,model,answer],signal);}
 };
}
module.exports={createAnswerCache};
