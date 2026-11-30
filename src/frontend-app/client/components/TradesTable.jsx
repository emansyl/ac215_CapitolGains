import React from 'react';
import {Link,useLocation} from 'react-router-dom';
import {SourceLink} from './SourceLink';
const unknown='Not reliably extracted — view filing';
export function TradesTable({rows,showMember=false}){const location=useLocation();return <><p className="hint">Scroll to see all columns</p><div className="table-scroll" role="region" aria-label="Recorded trades" tabIndex="0"><table><thead><tr>{['Transaction date','Asset / ticker','Type','Reported amount range',...(showMember?['Member']:[]),'Owner','Uncertainty','Filing'].map(x=><th scope="col" key={x}>{x}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={row.row_id||i}>
<td>{row.trade_date||'Date not reported'}</td><td>{row.asset_text||'Asset not reported'}{row.ticker&&<><br/><Link to={`/companies/${encodeURIComponent(row.ticker)}?tab=trades`} state={{returnTo:location.pathname+location.search}}>{row.ticker}</Link></>}</td>
<td>{({P:'Buy',S:'Sell','S (partial)':'Sell (partial)',E:'Exchange'})[row.txn_type]||row.txn_type||unknown}</td><td>{row.amount_range||unknown}</td>
{showMember&&<td>{row.member_id?<Link to={`/members/${encodeURIComponent(row.member_id)}`} state={{returnTo:location.pathname+location.search}}>{row.member}</Link>:row.member||'Member not reported'}{row.state_district&&<small>{row.state_district}</small>}</td>}
<td>{row.owner||'Owner not reported'}</td><td>{row.unsure&&<details><summary>Ticker match uncertain</summary>The extracted asset may not match this ticker. Check the original filing.</details>}{row.ocr&&<details><summary>Scanned filing</summary>Text was extracted from a scan and may contain errors.</details>}{!row.unsure&&!row.ocr&&'—'}</td>
<td><SourceLink href={row.filing_url} aria-label={`View filing for ${row.member||row.asset_text||'trade'} on ${row.trade_date||'unreported date'}, row ${i+1}`}>View filing</SourceLink></td></tr>)}</tbody></table></div></>;}
