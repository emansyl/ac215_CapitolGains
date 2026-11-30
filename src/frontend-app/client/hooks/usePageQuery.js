import {useEffect,useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {useResource} from './useResource';
const KINDS=['buy','sell','exchange','unclear'];
const versionPattern=/^sha256:[0-9a-f]{64}$/;
export function usePageQuery(type){
 const [params,setParams]=useSearchParams(); const [notice,setNotice]=useState('');
 const allowed=type==='directory'?['query','sort','offset','version']:type==='member'?['ticker','kind','offset','version']:['tab','kind','offset','version'];
 const offset=params.get('offset')||'0',version=params.get('version')||'';
 const ticker=(params.get('ticker')||'').trim().toUpperCase(),kind=params.get('kind')||'',query=(params.get('query')||'').trim();
 const invalid=[...params.keys()].some(k=>!allowed.includes(k)||params.getAll(k).length>1)||!/^\d+$/.test(offset)||!Number.isSafeInteger(Number(offset))||(version&&!versionPattern.test(version))||(Number(offset)>0&&!version)||(ticker&&!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker))||(kind&&!KINDS.includes(kind))||query.length>100||(params.has('sort')&&!['name','recent','trades'].includes(params.get('sort')))||(params.has('tab')&&!['overview','financials','trades'].includes(params.get('tab')));
 const clean=new URLSearchParams();if(query.length<=100&&query)clean.set('query',query);if(['name','recent','trades'].includes(params.get('sort')))clean.set('sort',params.get('sort'));if(ticker&&/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker))clean.set('ticker',ticker);if(KINDS.includes(kind))clean.set('kind',kind);if(type==='company')clean.set('tab',['overview','financials','trades'].includes(params.get('tab'))?params.get('tab'):'overview');
 const safe=invalid?clean:params;
 useEffect(()=>{if(invalid){setNotice('Invalid URL parameters. Showing the first page.');setParams(clean,{replace:true});}},[params.toString()]);
 function reset(values={},message){const next=new URLSearchParams(safe);next.delete('offset');next.delete('version');for(const [k,v]of Object.entries(values)){if(v)next.set(k,v);else next.delete(k);}if(message)setNotice(message);setParams(next,{replace:!!message});}
 function page(nextOffset,snapshot){const next=new URLSearchParams(safe);next.set('offset',String(Math.max(0,nextOffset)));next.set('version',snapshot);setParams(next);}
 return {params:safe,notice,reset,page,offset:Number(safe.get('offset')||0),version:safe.get('version')||undefined};
}
export function usePagedResource(key,loader,url){
 const resource=useResource(key,loader);
 useEffect(()=>{if(resource.status==='error'&&resource.error.status===409) url.reset({},'The trade dataset changed. Showing the first page of the new snapshot.');},[resource.status,resource.error]);
 return resource;
}
export function safeReturnTo(value,fallback='/members'){
 return typeof value==='string'&&/^\/(members|companies)(?:\/[A-Za-z0-9_.%-]+)?(?:\?[^#\\]*)?$/.test(value)?value:fallback;
}
