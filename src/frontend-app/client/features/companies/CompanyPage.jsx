import React from 'react';
import {Link,Navigate,useParams} from 'react-router-dom';
import {useDocumentTitle} from '../../hooks/useDocumentTitle';
import {TICKERS_SORTED} from '../../../shared/companies.mjs';
import {usePageQuery,usePagedResource,safeReturnTo} from '../../hooks/usePageQuery';
import {getTickerTrades} from '../../api/members';
import {Pagination} from '../../components/Pagination';
import {useLocation} from 'react-router-dom';
import {getJson} from '../../api/http';
import {useResource} from '../../hooks/useResource';
import {AsyncState} from '../../components/AsyncState';
import {TradesTable} from '../../components/TradesTable';
import {ReportOverview} from './ReportOverview';
import {FinancialsTable} from './FinancialsTable';
import {AskPanel} from '../ask/AskPanel';
import {ActivityPanel} from '../activity/ActivityPanel';
import {KindFilter,TradesSummary} from '../../components/TradeViz';
// The tickers with reports and Ask sources: the same list the server uses (shared/companies.mjs).
export const companies=TICKERS_SORTED;
// /companies/nvda and /companies/NVDA are the same page: redirect to the canonical upper-case URL so the Ask panel,
// heading and supported-ticker checks (all upper-case) apply.
export function CompanyPage(){const {ticker}=useParams();const location=useLocation();
 if(ticker!==ticker.toUpperCase())return <Navigate replace to={`/companies/${encodeURIComponent(ticker.toUpperCase())}${location.search}`} state={location.state}/>;
 return <CompanyReport ticker={ticker}/>;
}
function CompanyReport({ticker}){const url=usePageQuery('company'),location=useLocation(); const tab=url.params.get('tab')||'overview',kind=url.params.get('kind')||'';
 // Switching Overview/Financials/Trades must not refetch (and blank) the trade list: the tab is not part of its key.
 const tradeParams=new URLSearchParams(url.params);tradeParams.delete('tab');
 const report=useResource('report:'+ticker,({signal})=>getJson(`/api/report/${encodeURIComponent(ticker)}`,{signal}));
 const trades=usePagedResource('trades:'+ticker+'?'+tradeParams.toString(),({signal})=>getTickerTrades(ticker,{limit:50,offset:url.offset,version:url.version,kind:kind||undefined},{signal}),url);
 const noReport=report.status==='error'&&report.error.status===404;
 // Tab links keep the other query params (kind filter, paging) and only change the tab.
 const tabHref=t=>{const next=new URLSearchParams(url.params);next.set('tab',t);return '?'+next.toString();};
 useDocumentTitle(noReport?`${ticker} trades`:`${ticker} company report`);
 return <>{location.state?.returnTo&&<Link to={safeReturnTo(location.state.returnTo)}>Back to disclosures</Link>}{url.notice&&<p role="status">{url.notice}</p>}<div className="company-choices" aria-label="Supported reports">{companies.map(t=><Link key={t} to={`/companies/${t}`}>{t}</Link>)}</div>{(()=>{return <><h1 tabIndex="-1">{noReport?`${ticker} trades`:`${ticker} company report`}</h1>{!noReport&&<nav aria-label="Company sections">{['overview','financials','trades'].map(t=><Link aria-current={tab===t?'page':undefined} key={t} to={tabHref(t)}>{t[0].toUpperCase()+t.slice(1)}</Link>)}</nav>}</>;})()}
 {companies.includes(ticker)&&<section className="card" aria-labelledby="company-ask"><h2 id="company-ask">Ask about {ticker} filings</h2><p>Answers use {ticker} company sources unless your question names another supported company.</p><AskPanel ticker={ticker}/></section>}
 {report.status==='error'&&report.error.status===404?<section role="status"><h2>Financial report unavailable for this ticker</h2><p>Choose a supported report above. Available ticker trades remain below.</p></section>:<AsyncState resource={report} label="Could not load the company report." loading="Loading company report…">{r=>tab==='financials'?<FinancialsTable report={r}/>:tab==='trades'?<p>Report: {r.company} · {r.fiscal_year} · Snapshot: {r.data_version}</p>:<ReportOverview report={r}/>}</AsyncState>}
 <ActivityPanel params={{ticker}} scope="ticker" title={`Member trading in ${ticker}`}/>
 <section className="card"><h2>Matched ticker trades</h2><div className="trade-filters"><KindFilter kind={kind} onChange={k=>url.reset({kind:k})}/></div><AsyncState resource={trades} label="Could not load matched trades." loading="Loading matched trades…">{data=><><TradesSummary total={data.total} kind={kind}/>{data.trades.length?<TradesTable rows={data.trades} showMember/>:<p>{kind?'No recorded trades of this type.':'No recorded trades in the loaded snapshot.'}</p>}<Pagination data={data} onPage={url.page}/><p className="snapshot">Snapshot: {data.snapshot_version}</p></>}</AsyncState></section>
 {!companies.includes(ticker)&&<section className="card" aria-labelledby="company-ask"><h2 id="company-ask">Ask about {ticker} filings</h2><p>No company filings are loaded for {ticker}, so questions are unavailable here. Ask from a supported report: {companies.join(', ')}.</p></section>}</>;
}
