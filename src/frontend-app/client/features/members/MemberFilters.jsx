import React,{useEffect,useState} from 'react';
import {KindFilter} from '../../components/TradeViz';
// Ticker is typed then applied; the type filter applies instantly.
export function MemberFilters({ticker,kind,onChange}){
 const [t,setT]=useState(ticker);useEffect(()=>{setT(ticker);},[ticker]);
 return <div className="trade-filters">
  <KindFilter kind={kind} onChange={k=>onChange({kind:k})}/>
  <form onSubmit={e=>{e.preventDefault();onChange({ticker:t.trim().toUpperCase()});}}><label>Ticker<input value={t} maxLength={10} pattern="[A-Za-z][A-Za-z0-9.\-]{0,9}" onChange={e=>setT(e.target.value)}/></label><button>Apply filters</button>{(ticker||kind)&&<button type="button" onClick={()=>onChange({ticker:'',kind:''})}>Clear filters</button>}</form>
 </div>;
}
