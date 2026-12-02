import React,{useId} from 'react';
import {Link,useLocation} from 'react-router-dom';
import {SourceLink} from './SourceLink';
import {TICKERS} from '../../shared/companies.mjs';

// One color per trade type, reused everywhere (validated for color-blind separation on white).
// "Unclear" = type not reliably extracted from a scanned filing; it is always shown, never dropped.
export const KINDS=['buy','sell','exchange','unclear'];
export const KIND_LABEL={buy:'Buy',sell:'Sell',exchange:'Exchange',unclear:'Type unclear'};
const TXN={P:'buy',S:'sell','S (partial)':'sell',E:'exchange'};
export const kindOf=txnType=>TXN[txnType]||'unclear';
export const fmt=n=>Number(n||0).toLocaleString('en-US');
const pct=(n,total)=>total?Math.round(n/total*100):0;
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const monthLabel=(key,long=false)=>{const [y,m]=key.split('-');return long?`${MONTHS[m-1]} ${y}`:`${MONTHS[m-1]} '${y.slice(2)}`;};
export const shortDate=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return value||'Date not reported';
  const [y,m,d]=value.split('-');return `${MONTHS[m-1]} ${Number(d)}, ${y}`;
};

export function TypeBadge({txnType}){
  const kind=kindOf(txnType);
  const label=txnType==='S (partial)'?'Sell (partial)':KIND_LABEL[kind];
  return <span className={`badge badge-${kind}`} title={kind==='unclear'?'Type not reliably extracted from the filing. Check the original filing.':undefined}><span className="swatch" aria-hidden="true"/>{label}</span>;
}

// Instant type filter: All / Buys / Sells / Exchanges / Type unclear. Value '' means all.
const FILTER_LABEL={'':'All',buy:'Buys',sell:'Sells',exchange:'Exchanges',unclear:'Type unclear'};
export function KindFilter({kind,onChange,name='kind'}){
  return <fieldset className="segmented kind-filter"><legend>Show</legend>{['',...KINDS].map(k=><label key={k||'all'}><input type="radio" name={name} value={k} checked={kind===k} onChange={()=>onChange(k)}/>{k&&<span className={`swatch swatch-${k}`} aria-hidden="true"/>}{FILTER_LABEL[k]}</label>)}</fieldset>;
}
export function TradesSummary({total,kind}){
  return <p role="status" className="trades-summary"><strong>{fmt(total)}</strong> recorded {total===1?'trade':'trades'} found{kind?<> <span className="muted">({FILTER_LABEL[kind].toLowerCase()} only)</span></>:''}{total>1?<span className="muted"> · newest first</span>:''}</p>;
}

export function Legend(){
  return <ul className="legend" aria-label="Legend">{KINDS.map(k=><li key={k}><span className={`swatch swatch-${k}`} aria-hidden="true"/>{KIND_LABEL[k]}</li>)}</ul>;
}

// 100% stacked bar of buy / sell / exchange / unclear counts.
export function MixBar({counts,compact=false}){
  const total=KINDS.reduce((s,k)=>s+(counts[k]||0),0);
  const summary=KINDS.filter(k=>counts[k]).map(k=>`${fmt(counts[k])} ${k==='unclear'?'type unclear':k==='buy'?(counts[k]===1?'buy':'buys'):k==='sell'?(counts[k]===1?'sell':'sells'):(counts[k]===1?'exchange':'exchanges')}`).join(', ')||'No trades';
  return <div className={compact?'mix mix-compact':'mix'} role="img" aria-label={summary}>
    {total>0&&KINDS.map(k=>counts[k]>0&&<span key={k} className={`seg seg-${k}`} style={{flexGrow:counts[k]}}>{!compact&&pct(counts[k],total)>=8&&<span className="seg-label">{KIND_LABEL[k]} {pct(counts[k],total)}%</span>}</span>)}
  </div>;
}

function niceMax(v){if(v<=0)return 1;const p=10**Math.floor(Math.log10(v));const n=[1,2,2.5,5,10].find(x=>x*p>=v);return n*p;}

// Stacked monthly columns with a y-axis, focusable columns and a table fallback.
export function MonthlyColumns({monthly,title='Trades per month'}){
  const hatch=useId().replace(/:/g,'');
  const totals=monthly.map(m=>KINDS.reduce((s,k)=>s+m[k],0));
  const max=niceMax(Math.max(...totals,0));
  const W=720,H=220,L=44,R=8,T=10,B=28,cw=(W-L-R)/monthly.length,y=v=>T+(H-T-B)*(1-v/max);
  const ticks=[0,max/2,max];
  return <figure className="chart">
    <figcaption className="chart-title">{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className="columns" role="group" aria-label={`${title}, ${monthLabel(monthly[0].month,true)} to ${monthLabel(monthly.at(-1).month,true)}`}>
      <defs><pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="var(--unclear)"/><line x1="0" y1="0" x2="0" y2="5" stroke="#fff" strokeWidth="2"/></pattern></defs>
      {ticks.map(t=><g key={t}><line x1={L} x2={W-R} y1={y(t)} y2={y(t)} className="grid"/><text x={L-6} y={y(t)+4} textAnchor="end" className="axis">{fmt(t)}</text></g>)}
      {monthly.map((m,i)=>{let acc=0;const x=L+i*cw+cw*0.15,w=cw*0.7;
        const label=`${monthLabel(m.month,true)}: ${fmt(totals[i])} trades — ${fmt(m.buy)} buys, ${fmt(m.sell)} sells, ${fmt(m.exchange)} exchanges, ${fmt(m.unclear)} type unclear`;
        return <g key={m.month} tabIndex="0" className="col" aria-label={label}><title>{label}</title>
          <rect x={L+i*cw} y={T} width={cw} height={H-T-B} className="hit"/>
          {KINDS.map(k=>{if(!m[k])return null;const y0=y(acc),y1=y(acc+m[k]);acc+=m[k];return <rect key={k} x={x} y={y1} width={w} height={Math.max(0,y0-y1)} fill={k==='unclear'?`url(#${hatch})`:`var(--${k})`}/>;})}
          {(i%3===0||i===monthly.length-1)&&<text x={x+w/2} y={H-8} textAnchor="middle" className="axis">{monthLabel(m.month)}</text>}
        </g>;})}
    </svg>
    <Legend/>
    <details className="as-table"><summary>Show as table</summary><div className="table-scroll"><table><thead><tr><th scope="col">Month</th>{KINDS.map(k=><th scope="col" key={k}>{KIND_LABEL[k]}</th>)}<th scope="col">Total</th></tr></thead><tbody>{monthly.map((m,i)=><tr key={m.month}><td>{monthLabel(m.month,true)}</td>{KINDS.map(k=><td key={k}>{fmt(m[k])}</td>)}<td>{fmt(totals[i])}</td></tr>)}</tbody></table></div></details>
  </figure>;
}

const SUPPORTED=TICKERS;
export function TopTickers({items,title='Most-traded tickers'}){
  const max=Math.max(1,...items.map(t=>t.total));
  return <figure className="chart">
    <figcaption className="chart-title">{title}</figcaption>
    {items.length?<ol className="tickers">{items.map(t=><li key={t.ticker}>
      <span className="tk">{SUPPORTED.includes(t.ticker)?<Link to={`/companies/${t.ticker}?tab=trades`}>{t.ticker}</Link>:t.ticker}</span>
      <span className="tk-bar" style={{width:`${t.total/max*100}%`}}><MixBar counts={t} compact/></span>
      <span className="num">{fmt(t.total)}</span>
    </li>)}</ol>:<p className="muted">No tickers recorded.</p>}
  </figure>;
}

export function RecentFeed({items,showMember=true,title='Latest disclosed trades'}){
  const location=useLocation();
  return <section className="feed" aria-labelledby={`feed-${title.replace(/\W+/g,'-')}`}>
    <h2 id={`feed-${title.replace(/\W+/g,'-')}`}>{title}</h2>
    {items.length?<ol className="feed-list">{items.map((r,i)=><li key={r.row_id||i} className="feed-row">
      <span className="feed-date">{shortDate(r.trade_date)}</span>
      <TypeBadge txnType={r.txn_type}/>
      <span className="feed-asset"><strong>{r.ticker||'—'}</strong> <span className="muted ellipsis" title={r.asset_text||''}>{r.asset_text||'Asset not reported'}</span></span>
      <span className="feed-amount">{r.amount_range||'Amount not reported'}</span>
      {showMember&&<span className="feed-member">{r.member_id?<Link to={`/members/${encodeURIComponent(r.member_id)}`} state={{returnTo:location.pathname+location.search}}>{r.member}</Link>:r.member||'Member not reported'} <span className="muted">{r.state_district||''}</span></span>}
      <span className="feed-filing"><SourceLink href={r.filing_url} aria-label={`View filing for ${r.member||'trade'} ${r.ticker||''} on ${r.trade_date||'unreported date'}`}>Filing</SourceLink></span>
    </li>)}</ol>:<p className="muted">No dated trades in the loaded snapshot.</p>}
  </section>;
}
