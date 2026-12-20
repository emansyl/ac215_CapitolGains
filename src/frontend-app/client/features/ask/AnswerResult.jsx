import React from 'react';
import {SourcePassages,sourceAnchor} from './SourcePassages';

export const STATUS_COPY={
  retrieving:'Retrieving sources…',
  generating:'Sources ready. Generating answer…',
  complete:'Answer complete.',
  stopped:'Stopped. This answer is incomplete.',
  no_sources:'No matching sources were found for this question.',
};
export function statusMessage(answer){
  if(answer.status==='failed'&&answer.error?.code==='rate_limited')return `You're asking quickly. Please wait ${answer.error.retryAfter?`${answer.error.retryAfter} seconds`:'a minute'}, then press Retry.`;
  if(answer.status==='failed')return answer.error?.code==='interrupted'?'Connection interrupted. Partial answer shown.':`Answer failed: ${answer.error?.message||'Unknown error.'}${answer.text?' Partial answer shown.':''}`;
  return STATUS_COPY[answer.status]||'';
}

// Turn [F] and valid [n] markers into in-page anchors; everything else stays plain text.
function citedText(text,prefix,sourceCount,hasFacts){
  const parts=[];let last=0;
  for(const m of text.matchAll(/\[(F|\d{1,3})\]/g)){
    const key=m[1],n=Number(key);
    const valid=key==='F'?hasFacts:n>=1&&n<=sourceCount;
    if(!valid)continue;
    if(m.index>last)parts.push(text.slice(last,m.index));
    const target=key==='F'?`${prefix}-facts`:sourceAnchor(prefix,n);
    parts.push(<a key={m.index} className="cite" href={'#'+target} aria-label={key==='F'?'[F] Computed facts':`[${n}] Source ${n}`} onClick={()=>openTarget(target)}>[{key}]</a>);
    last=m.index+m[0].length;
  }
  if(last<text.length)parts.push(text.slice(last));
  return parts;
}
function openTarget(id){const el=document.getElementById(id);const details=el?.querySelector('details');if(details)details.open=true;}

export function AnswerResult({answer,onStop,onRetry}){
  const {context,status,text,question,ticker,id}=answer;
  const prefix=`ask-${id}`;
  const scope=context?.tickers?.length?context.tickers.join(', '):ticker||'All available company sources';
  const hasFacts=Boolean(context?.facts||context?.trade_summary);
  const canRetry=status==='stopped'||(status==='failed'&&answer.error?.retryable!==false);
  return <section className="answer card" aria-label="Answer">
    <p className="question"><span className="muted">Question</span><br/><strong>{question}</strong></p>
    <p className="muted">Sources: {scope}{context?.data_version?` · Source snapshot ${context.data_version}`:''}</p>
    <div className="ask-actions">
      {answer.active&&<button type="button" onClick={onStop}>Stop</button>}
      {canRetry&&<button type="button" onClick={onRetry}>Retry</button>}
      {answer.error?.code==='authentication_required'&&<a href="/login">Sign in</a>}
    </div>
    {context?.trade_summary&&<div className="trade-facts" data-testid="trade-summary">
      <h3>From House disclosures</h3>
      <p className="muted">Computed from every matched trade report, not model-generated.</p>
      <p className="prewrap">{context.trade_summary}</p>
    </div>}
    {text?<div className="generated">
      <h3>Generated answer</h3>
      <p className="prewrap" data-testid="answer-text">{citedText(text,prefix,context?.results?.length||0,hasFacts)}</p>
    </div>:answer.active&&<p className="answer-pending muted">Writing the answer… The first answer after the site has been idle can take about 40 seconds.</p>}
    {context&&<div className="evidence">
      <h3>Sources used</h3>
      {hasFacts&&<div id={`${prefix}-facts`} className="facts">
        <details>
          <summary>Computed facts</summary>
          <p className="muted">Deterministic figures from filings and disclosure records, not model-generated.</p>
          {context.facts&&<p className="prewrap">{context.facts}</p>}
        </details>
      </div>}
      <h4>Source passages</h4>
      <SourcePassages prefix={prefix} results={context.results}/>
    </div>}
  </section>;
}
