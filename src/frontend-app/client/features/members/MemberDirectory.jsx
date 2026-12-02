import React,{useEffect,useState} from 'react';
import {Link,useLocation} from 'react-router-dom';
import {listMembers} from '../../api/members';
import {usePageQuery,usePagedResource} from '../../hooks/usePageQuery';
import {AsyncState} from '../../components/AsyncState';
import {Pagination} from '../../components/Pagination';
import {MixBar,fmt,shortDate} from '../../components/TradeViz';
import {ActivityPanel} from '../activity/ActivityPanel';
import {useDocumentTitle} from '../../hooks/useDocumentTitle';
const SORTS=[['recent','Most recent'],['trades','Most trades'],['name','Name']];
export function MemberDirectory(){
 const url=usePageQuery('directory'),location=useLocation(),query=url.params.get('query')||'',sort=url.params.get('sort')||'recent';
 useDocumentTitle(query?`House Members matching “${query}”`:'House Members');
 const [input,setInput]=useState(query);useEffect(()=>setInput(query),[query]);
 const resource=usePagedResource('members:'+url.params.toString(),({signal})=>listMembers({query,sort,offset:url.offset,version:url.version,limit:50},{signal}),url);
 return <>
  <h1 tabIndex="-1">House Members</h1>
  <p>Stock trades disclosed by House members in the loaded periodic transaction reports. This is not a current House roster. Amounts are reported ranges.</p>
  <ActivityPanel title="House trading activity"/>
  <section className="card" aria-labelledby="members-heading">
   <h2 id="members-heading">Members</h2>
   <div className="directory-controls">
    <form onSubmit={e=>{e.preventDefault();url.reset({query:input.trim()});}}><label>Member name<input maxLength={100} value={input} onChange={e=>setInput(e.target.value)}/></label><button>Search</button><button type="button" onClick={()=>{setInput('');url.reset({query:''});}}>Clear search</button></form>
    <fieldset className="segmented"><legend>Sort by</legend>{SORTS.map(([v,l])=><label key={v}><input type="radio" name="sort" value={v} checked={sort===v} onChange={()=>url.reset({sort:v==='recent'?'':v})}/>{l}</label>)}</fieldset>
   </div>
   {url.notice&&<p role="status" className="notice">{url.notice}</p>}
   <AsyncState resource={resource} label="Trade data is temporarily unavailable." loading="Loading members…">{data=><>
    <p role="status">{data.total} {data.total===1?'member':'members'} found</p>
    {!data.members.length?<p>{query?`No members match ‘${query}’`:'No members found in the loaded disclosures.'}</p>:
    <ul className="member-rows">{data.members.map(m=><li key={m.id}>
     <span className="mr-name"><Link to={`/members/${encodeURIComponent(m.id)}`} state={{returnTo:location.pathname+location.search}}>{m.name}</Link> <span className="muted">{m.state_district||'District not reported'}</span></span>
     <span className="mr-count num">{fmt(m.trade_count)} {m.trade_count===1?'trade':'trades'}</span>
     <span className="mr-mix">{'buy_count' in m&&<MixBar compact counts={{buy:m.buy_count,sell:m.sell_count,exchange:m.exchange_count,unclear:m.unclear_count}}/>}</span>
     <span className="mr-latest muted">Latest: {m.latest_trade_date?shortDate(m.latest_trade_date):'Date not reported'}</span>
    </li>)}</ul>}
    <Pagination data={data} onPage={url.page}/>
   </>}</AsyncState>
  </section>
 </>;
}
