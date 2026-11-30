import React from 'react';
import {Link,useLocation} from 'react-router-dom';
import {SourceLink} from './SourceLink';
import {TypeBadge,shortDate} from './TradeViz';
const unknown='Not reliably extracted — view filing';
const OWNER={SP:'Spouse',JT:'Joint',DC:'Dependent child',Self:'Self'};
export function TradesTable({rows,showMember=false}){
 const location=useLocation();
 const cols=['Date','Ticker / asset','Type','Amount range',...(showMember?['Member']:[]),'Owner','Filing'];
 return <><p className="hint table-hint">Scroll to see all columns</p><div className="table-scroll" role="region" aria-label="Recorded trades" tabIndex="0"><table className="trades"><thead><tr>{cols.map(x=><th scope="col" key={x}>{x}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={row.row_id||i}>
  <td className="nowrap" data-label="Date">{row.trade_date?shortDate(row.trade_date):'Date not reported'}</td>
  <td data-label="Ticker / asset"><span>{row.ticker?<Link className="tk-link" to={`/companies/${encodeURIComponent(row.ticker)}?tab=trades`} state={{returnTo:location.pathname+location.search}}>{row.ticker}</Link>:<strong>—</strong>}<small className="muted">{row.asset_text||'Asset not reported'}</small></span></td>
  <td data-label="Type"><span><TypeBadge txnType={row.txn_type}/>
   {row.unsure&&<details><summary>Ticker match uncertain</summary>The extracted asset may not match this ticker. Check the original filing.</details>}
   {row.ocr&&<details><summary>Scanned filing</summary>Text was extracted from a scan and may contain errors.</details>}</span></td>
  <td data-label="Amount range">{row.amount_range||<span className="muted">{unknown}</span>}</td>
  {showMember&&<td data-label="Member"><span>{row.member_id?<Link to={`/members/${encodeURIComponent(row.member_id)}`} state={{returnTo:location.pathname+location.search}}>{row.member}</Link>:row.member||'Member not reported'}{row.state_district&&<small className="muted">{row.state_district}</small>}</span></td>}
  <td data-label="Owner">{row.owner?<abbr title={OWNER[row.owner]||row.owner}>{row.owner}</abbr>:<span className="muted" title="Owner not reported">—</span>}</td>
  <td data-label="Filing"><SourceLink href={row.filing_url} aria-label={`View filing for ${row.member||row.asset_text||'trade'} on ${row.trade_date||'unreported date'}, row ${i+1}`}>View filing</SourceLink></td></tr>)}</tbody></table></div></>;
}
