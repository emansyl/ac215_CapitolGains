import React from 'react';
export function TrendChart({points=[],label}){
 const finite=points.filter(p=>Number.isFinite(p.value)); if(!finite.length)return <p>{label}: Not available</p>;
 const lo=Math.min(0,...finite.map(p=>p.value)),hi=Math.max(...finite.map(p=>p.value)); const domain=hi-lo||1;
 const xy=(p,i)=>[30+i*540/Math.max(1,points.length-1),150-(p.value-lo)/domain*120];
 return <svg viewBox="0 0 600 190" role="img" aria-label={label}><title>{label}. Underlying values in Financials.</title>{points.map((p,i)=>Number.isFinite(p.value)&&<g key={i}>{i>0&&Number.isFinite(points[i-1].value)&&<line x1={xy(points[i-1],i-1)[0]} y1={xy(points[i-1],i-1)[1]} x2={xy(p,i)[0]} y2={xy(p,i)[1]} stroke="currentColor" strokeWidth="3"/>}<circle cx={xy(p,i)[0]} cy={xy(p,i)[1]} r="4" fill="currentColor"/><text x={xy(p,i)[0]} y="180" textAnchor="middle" fontSize="12">{p.fy}</text></g>)}</svg>;
}
