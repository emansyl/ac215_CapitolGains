import React from 'react';
export const usd=v=>{const a=Math.abs(v),s=v<0?'-':'';return a>=1e12?`${s}$${(a/1e12).toFixed(1)}T`:a>=1e9?`${s}$${(a/1e9).toFixed(1)}B`:a>=1e6?`${s}$${(a/1e6).toFixed(1)}M`:`${s}$${Math.round(a).toLocaleString('en-US')}`;};
export const percent=v=>`${Number(v).toFixed(1)}%`;
function ticks(lo,hi){
 const span=hi-lo||Math.abs(hi)||1,raw=span/3,p=10**Math.floor(Math.log10(raw)),step=[1,2,2.5,5,10].find(n=>n*p>=raw)*p;
 const out=[];for(let v=Math.floor(lo/step)*step;v<=hi+step*0.001;v+=step)out.push(+v.toPrecision(12));
 if(out.at(-1)<hi)out.push(out.at(-1)+step);return out;
}
// Labeled line chart: title with units, y-axis gridlines incl. zero, values on first/last/min/max points, focusable points.
export function TrendChart({points=[],label,format=v=>String(v)}){
 const finite=points.filter(p=>Number.isFinite(p.value));
 if(!finite.length)return <p>{label}: Not available</p>;
 const vals=finite.map(p=>p.value),yt=ticks(Math.min(0,...vals),Math.max(0,...vals)),lo=yt[0],hi=yt.at(-1);
 const W=560,H=230,L=64,R=24,T=24,B=30;
 const x=i=>L+i*(W-L-R)/Math.max(1,points.length-1),y=v=>T+(H-T-B)*(1-(v-lo)/(hi-lo||1));
 const idx=points.map((p,i)=>i).filter(i=>Number.isFinite(points[i].value));
 const minI=idx.reduce((a,i)=>points[i].value<points[a].value?i:a,idx[0]),maxI=idx.reduce((a,i)=>points[i].value>points[a].value?i:a,idx[0]);
 const labelled=new Set([idx[0],idx.at(-1),minI,maxI]);
 const path=idx.map((i,n)=>`${n&&Number.isFinite(points[i-1]?.value)?'L':'M'}${x(i)},${y(points[i].value)}`).join('');
 return <figure className="chart trend">
  <figcaption className="chart-title">{label}</figcaption>
  <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`${label}: ${finite.map(p=>`${p.fy} ${format(p.value)}`).join(', ')}`}>
   {yt.map(t=><g key={t}><line x1={L} x2={W-R} y1={y(t)} y2={y(t)} className={t===0?'grid zero':'grid'}/><text x={L-8} y={y(t)+4} textAnchor="end" className="axis">{format(t)}</text></g>)}
   <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2.5"/>
   {points.map((p,i)=><g key={i}>
    <text x={x(i)} y={H-8} textAnchor="middle" className="axis">{p.fy}</text>
    {Number.isFinite(p.value)&&<g tabIndex="0" className="pt" aria-label={`${p.fy}: ${format(p.value)}`}><title>{`${p.fy}: ${format(p.value)}`}</title>
     <circle cx={x(i)} cy={y(p.value)} r="5" fill="var(--accent)" stroke="#fff" strokeWidth="2"/>
     {labelled.has(i)&&<text x={x(i)} y={y(p.value)-10} textAnchor={i===idx.at(-1)?'end':i===idx[0]?'start':'middle'} className="val">{format(p.value)}</text>}
    </g>}
   </g>)}
  </svg>
 </figure>;
}
