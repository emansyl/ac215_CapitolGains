import React,{useEffect,useRef} from 'react';
import {Link,useLocation,useParams} from 'react-router-dom';
import {getMemberTrades} from '../../api/members';
import {useResource} from '../../hooks/useResource';
import {usePageQuery,usePagedResource,safeReturnTo} from '../../hooks/usePageQuery';
import {AsyncState} from '../../components/AsyncState';
import {Pagination} from '../../components/Pagination';
import {TradesTable} from '../../components/TradesTable';
import {MemberFilters} from './MemberFilters';
import {AskPanel} from '../ask/AskPanel';
export function MemberDetail(){const {id}=useParams(),location=useLocation(),url=usePageQuery('member');const ticker=url.params.get('ticker')||'',kind=url.params.get('kind')||'';
 const identity=useResource('identity:'+id,({signal})=>getMemberTrades(id,{limit:1,offset:0},{signal}));
 const resource=usePagedResource(id+url.params.toString(),({signal})=>getMemberTrades(id,{ticker,kind,offset:url.offset,version:url.version,limit:50},{signal}),url);
 const member=identity.data?.member||resource.data?.member;
 const heading=useRef();useEffect(()=>{if(member)heading.current?.focus();},[id,member?.name]);
 return <><Link to={safeReturnTo(location.state?.returnTo)}>Back to House Members</Link><h1 tabIndex="-1" ref={heading}>{member?.name||'Member disclosures'}</h1>{member&&<p>{member.state_district||'District not reported'}</p>}<p>Amounts are reported ranges. Records may include amended or duplicate disclosures.</p><p>Most recent recorded transaction: {identity.data?.trades[0]?.trade_date||'Date not reported'}</p><h2>Recent recorded trades</h2><MemberFilters ticker={ticker} kind={kind} onChange={url.reset}/>{url.notice&&<p className="notice" role="status">{url.notice}</p>}
 {resource.status==='error'&&[404,422].includes(resource.error.status)?<p role="alert">This member is not available in the loaded snapshot</p>:<AsyncState resource={resource} label="Trade data is temporarily unavailable." loading="Loading recorded trades…">{data=><><p role="status">{data.total} recorded {data.total===1?'trade':'trades'} found</p><p className="snapshot">Snapshot: {data.snapshot_version}</p>{data.trades.length?<TradesTable rows={data.trades}/>:<p>{ticker||kind?'No recorded trades match these filters':'No recorded trades in the loaded snapshot.'}</p>}<Pagination data={data} onPage={url.page}/></>}</AsyncState>}
 <details className="card ask-disclosure"><summary>Ask about company filings</summary><p>Answers use available company sources. They are not filtered to this member or these trade filters.</p><AskPanel/></details></>;
}
