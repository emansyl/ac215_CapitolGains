import React,{useState} from 'react';
import {useAnswer} from '../../hooks/useAnswer';
import {AnswerResult,statusMessage} from './AnswerResult';

// ticker is passed only on company pages. Member pages never inherit one.
export function AskPanel({ticker}){
  const answer=useAnswer();
  const [input,setInput]=useState('');
  const submit=e=>{e.preventDefault();const q=input.trim().slice(0,500);if(!q||answer.active)return;answer.start(q,ticker);};
  return <div className="ask">
    <form onSubmit={submit} className="ask-form">
      <label htmlFor={`ask-input-${ticker||'all'}`}>Question</label>
      <div className="ask-row">
        <input id={`ask-input-${ticker||'all'}`} value={input} maxLength={500} onChange={e=>setInput(e.target.value)} placeholder={ticker?`e.g. How did ${ticker} revenue change?`:'e.g. How did NVIDIA revenue change?'}/>
        <button type="submit" disabled={answer.active||!input.trim()}>Ask</button>
      </div>
    </form>
    <p role="status" aria-live="polite" className={`ask-status ask-${answer.status}`}>{statusMessage(answer)}</p>
    {answer.status!=='idle'&&<AnswerResult answer={answer} onStop={answer.stop} onRetry={answer.retry}/>}
  </div>;
}
