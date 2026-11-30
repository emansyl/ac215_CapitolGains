import React,{useEffect,useState} from 'react';
import {Link,useLocation} from 'react-router-dom';
import {listMembers} from '../../api/members';
import {usePageQuery,usePagedResource} from '../../hooks/usePageQuery';
import {AsyncState} from '../../components/AsyncState';
import {Pagination} from '../../components/Pagination';
export function MemberDirectory(){const url=usePageQuery('directory'),location=useLocation(),query=url.params.get('query')||'';const [input,setInput]=useState(query);useEffect(()=>setInput(query),[query]);
 const resource=usePagedResource('members:'+url.params.toString(),({signal})=>listMembers({query,offset:url.offset,version:url.version,limit:50},{signal}),url);
 return <><h1 tabIndex="-1">House Members</h1><p>House members found in the loaded disclosures. This is not a current House roster.</p><form onSubmit={e=>{e.preventDefault();url.reset({query:input.trim()});}}><label>Member name<input maxLength={100} value={input} onChange={e=>setInput(e.target.value)}/></label><button>Search</button><button type="button" onClick={()=>{setInput('');url.reset({query:''});}}>Clear search</button></form>{url.notice&&<p role="status" className="notice">{url.notice}</p>}<AsyncState resource={resource} label="Trade data is temporarily unavailable. Try again.">{data=><><p role="status">{data.total} members found</p>{!data.members.length?<p>{query?`No members match ‘${query}’`:'No members found in the loaded disclosures.'}</p>:<ul className="members">{data.members.map(m=><li className="card" key={m.id}><h2><Link to={`/members/${encodeURIComponent(m.id)}`} state={{returnTo:location.pathname+location.search}}>{m.name}</Link></h2><p>{m.state_district||'District not reported'}</p><p>{m.trade_count} recorded trades</p><p>Most recent recorded transaction: {m.latest_trade_date||'Date not reported'}</p></li>)}</ul>}<Pagination data={data} onPage={url.page}/><p className="snapshot">Snapshot: {data.snapshot_version}</p></>}</AsyncState></>;
}
