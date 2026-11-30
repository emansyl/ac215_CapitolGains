import {getJson} from './http';
const url=(base,params)=>base+'?'+new URLSearchParams(Object.entries(params).filter(([,v])=>v!==''&&v!=null));
export const listMembers=(params,options)=>getJson(url('/api/members',params),options);
export const getMemberTrades=(id,params,options)=>getJson(url(`/api/members/${encodeURIComponent(id)}/trades`,params),options);
export const getTickerTrades=(ticker,params,options)=>getJson(url(`/api/trades/${encodeURIComponent(ticker)}`,params),options);
export const getActivity=(params,options)=>getJson(url('/api/activity',params),options);
