import {useEffect,useRef,useState} from 'react';
export function useResource(key,load) {
  const loader=useRef(load); loader.current=load;
  const [attempt,setAttempt]=useState(0);
  const [state,setState]=useState({key:null,status:'loading',data:null,error:null});
  useEffect(()=>{
    const controller=new AbortController(); let current=true;
    setState({key,status:'loading',data:null,error:null});
    Promise.resolve().then(()=>loader.current({signal:controller.signal})).then(data=>{
      if(current) setState({key,status:'success',data,error:null});
    },error=>{if(current) setState({key,status:'error',data:null,error});});
    return ()=>{current=false;controller.abort();};
  },[key,attempt]);
  return {...(state.key===key?state:{status:'loading',data:null,error:null}),retry:()=>setAttempt(n=>n+1)};
}
