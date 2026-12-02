import {useCallback,useEffect,useReducer,useRef} from 'react';
import {streamAnswer} from '../api/stream';

// Ask states: idle/retrieving/generating/complete/stopped/failed/no_sources.
// Each attempt freezes its submitted question and requested scope; events are tagged
// with the attempt id so a stopped, replaced or unmounted attempt can never append.
const initial={id:0,status:'idle',question:'',ticker:null,context:null,text:'',error:null};
export const ACTIVE=new Set(['retrieving','generating']);

function reducer(state,action){
  if(action.type==='start')return {...initial,id:action.id,status:'retrieving',question:action.question,ticker:action.ticker};
  if(action.id!==state.id)return state;
  if(action.type!=='stop'&&!ACTIVE.has(state.status))return state;
  switch(action.type){
  case 'status':return {...state,status:action.stage};
  case 'context':return {...state,context:action.context};
  case 'delta':return {...state,text:state.text+action.text};
  case 'done':return {...state,status:'complete',text:action.answer};
  case 'error':return {...state,status:action.error.code==='no_sources'?'no_sources':'failed',error:action.error};
  case 'stop':return ACTIVE.has(state.status)?{...state,status:'stopped'}:state;
  default:return state;
  }
}

export function useAnswer(){
  const [state,dispatch]=useReducer(reducer,initial);
  const attempt=useRef({id:0,controller:null});

  const abortCurrent=useCallback(()=>{attempt.current.controller?.abort(new DOMException('Stopped','AbortError'));attempt.current.controller=null;},[]);

  const start=useCallback((question,ticker)=>{
    abortCurrent();
    const id=attempt.current.id+1,controller=new AbortController();
    attempt.current={id,controller};
    dispatch({type:'start',id,question,ticker:ticker||null});
    const input=ticker?{query:question,ticker}:{query:question};
    streamAnswer(input,{signal:controller.signal,onEvent:(event,data)=>{
      if(attempt.current.id!==id)return;
      if(event==='status')dispatch({type:'status',id,stage:data.stage});
      else if(event==='context')dispatch({type:'context',id,context:data});
      else if(event==='delta')dispatch({type:'delta',id,text:data.text});
      else if(event==='done')dispatch({type:'done',id,answer:data.answer});
      else if(event==='error')dispatch({type:'error',id,error:data});
    }}).catch(error=>{
      if(attempt.current.id!==id||controller.signal.aborted)return;
      dispatch({type:'error',id,error:{code:error?.code||'interrupted',message:error?.message||'Connection interrupted. Partial answer shown.',retryable:typeof error?.details?.retryable==='boolean'?error.details.retryable:!(error?.status>=400&&error?.status<500),status:error?.status,retryAfter:error?.details?.retry_after}});
    }).finally(()=>{if(attempt.current.id===id)attempt.current.controller=null;});
  },[abortCurrent]);

  const stop=useCallback(()=>{abortCurrent();dispatch({type:'stop',id:attempt.current.id});},[abortCurrent]);
  const retry=useCallback(()=>{if(state.question)start(state.question,state.ticker);},[start,state.question,state.ticker]);

  // Route change unmounts the panel: abort generation and orphan any late events.
  useEffect(()=>()=>{attempt.current.id+=1;abortCurrent();},[abortCurrent]);

  return {...state,active:ACTIVE.has(state.status),start,stop,retry};
}
