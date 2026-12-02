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
import {ActivityPanel} from '../activity/ActivityPanel';
import {shortDate,TradesSummary} from '../../components/TradeViz';
import {useDocumentTitle} from '../../hooks/useDocumentTitle';
export function MemberDetail(){const {id}=useParams(),location=useLocation(),url=usePageQuery('member');const ticker=url.params.get('ticker')||'',kind=url.params.get('kind')||'';
 const identity=useResource('identity:'+id,({signal})=>getMemberTrades(id,{limit:1,offset:0},{signal}));
 const resource=usePagedResource(id+url.params.toString(),({signal})=>getMemberTrades(id,{ticker,kind,offset:url.offset,version:url.version,limit:50},{signal}),url);
 const member=identity.data?.member||resource.data?.member;
 const missing=[identity,resource].some(r=>r.status==='error'&&[404,422].includes(r.error?.status));
 useDocumentTitle(member?.name?`${member.name}: recorded trades`:missing?'Member not found':'Member disclosures');
 const heading=useRef();useEffect(()=>{if(member)heading.current?.focus();},[id,member?.name]);
 return <><Link to={safeReturnTo(location.state?.returnTo)}>Back to House Members</Link><h1 tabIndex="-1" ref={heading}>{member?.name||'Member disclosures'}</h1>{member&&<p>{member.state_district||'District not reported'}</p>}<p className="muted">Amounts are reported ranges. Records may include amended or duplicate disclosures. Most recent recorded transaction: {identity.data?.trades[0]?.trade_date?shortDate(identity.data.trades[0].trade_date):'Date not reported'}.</p>{identity.status==='success'&&<ActivityPanel params={{member_id:id}} scope="member"/>}<h2>Recorded trades</h2><MemberFilters ticker={ticker} kind={kind} onChange={url.reset}/>{url.notice&&<p className="notice" role="status">{url.notice}</p>}
 {resource.status==='error'&&[404,422].includes(resource.error.status)?<p role="alert">This member is not available in the loaded snapshot</p>:<AsyncState resource={resource} label="Trade data is temporarily unavailable." loading="Loading recorded trades…">{data=><><TradesSummary total={data.total} kind={kind}/>{data.trades.length?<TradesTable rows={data.trades}/>:<p>{ticker||kind?'No recorded trades match these filters.':'No recorded trades in the loaded snapshot.'}</p>}<Pagination data={data} onPage={url.page}/><p className="snapshot">Snapshot: {data.snapshot_version.slice(0,19)}</p></>}</AsyncState>}
 <details className="card ask-disclosure"><summary>Ask about company filings</summary><p>Answers use available company sources. They are not filtered to this member or these trade filters.</p><AskPanel/></details></>;
}
