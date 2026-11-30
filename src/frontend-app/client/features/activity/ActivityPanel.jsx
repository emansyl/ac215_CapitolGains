import React from 'react';
import {getActivity} from '../../api/members';
import {useResource} from '../../hooks/useResource';
import {MixBar,MonthlyColumns,TopTickers,RecentFeed,fmt,monthLabel} from '../../components/TradeViz';

// Activity summary for the whole House (no params), one member ({member_id}) or one ticker ({ticker}).
// Failures never block the page: the list/table below keeps working.
export function ActivityPanel({params={},scope='house',title}){
  const key='activity:'+new URLSearchParams(params).toString();
  const resource=useResource(key,({signal})=>getActivity(params,{signal}));
  if(resource.status==='loading')return <section className="card activity" aria-busy="true"><p role="status" className="loading">Loading activity…</p><div className="skeleton" style={{height:16}}/><div className="skeleton" style={{height:200,marginTop:16}}/></section>;
  const valid=resource.status==='success'&&resource.data?.totals&&Array.isArray(resource.data.monthly)&&resource.data.monthly.length&&Array.isArray(resource.data.top_tickers)&&Array.isArray(resource.data.recent)&&resource.data.window;
  if(resource.status==='error'||!valid)return <section className="card activity" role="alert"><p>Activity charts are unavailable right now.{scope==='house'?' The member list below still works.':''}</p><button type="button" onClick={resource.retry}>Try again</button></section>;
  const a=resource.data,t=a.totals;
  const excluded=Math.max(0,t.trades-a.monthly.reduce((s,m)=>s+m.buy+m.sell+m.exchange+m.unclear,0));
  const counts={buy:t.buy,sell:t.sell,exchange:t.exchange,unclear:t.unclear};
  return <section className="card activity" aria-labelledby={`act-${scope}`}>
    <h2 id={`act-${scope}`}>{title||'Trading activity'}</h2>
    <p className="lede">{scope==='house'?<>{fmt(t.trades)} disclosed trades by {fmt(t.members)} members</>:<>{fmt(t.trades)} disclosed {t.trades===1?'trade':'trades'}{scope==='ticker'&&t.members?` by ${fmt(t.members)} ${t.members===1?'member':'members'}`:''}</>}</p>
    <MixBar counts={counts}/>
    <p className="muted mix-caption">{fmt(t.buy)} {t.buy===1?'buy':'buys'} · {fmt(t.sell)} {t.sell===1?'sell':'sells'}{t.exchange?` · ${fmt(t.exchange)} ${t.exchange===1?'exchange':'exchanges'}`:''} · {fmt(t.unclear)} type unclear <span className="hint">(type not reliably extracted from scanned filings)</span></p>
    {t.trades>=5&&<div className={scope==='ticker'?'activity-grid one':'activity-grid'}>
      <div>
        <MonthlyColumns monthly={a.monthly}/>
        <p className="hint">By trade date, {monthLabel(a.window.from,true)} – {monthLabel(a.window.to,true)}.{excluded?` ${fmt(excluded)} ${excluded===1?'trade':'trades'} with missing or out-of-range dates are not charted.`:''}</p>
      </div>
      {scope!=='ticker'&&<TopTickers items={a.top_tickers.slice(0,scope==='house'?10:5)}/>}
    </div>}
    {scope==='house'&&<RecentFeed items={a.recent.slice(0,15)}/>}
  </section>;
}
