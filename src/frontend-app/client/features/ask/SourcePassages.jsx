import React from 'react';
import {SourceLink} from '../../components/SourceLink';

export const sourceAnchor=(prefix,n)=>`${prefix}-source-${n}`;

// Numbered, expandable retrieved passages. Rendered as text nodes only.
export function SourcePassages({prefix,results}){
  if(!results.length)return <p>No document passages were retrieved for this question.</p>;
  return <ol className="sources">{results.map((r,i)=>{const n=i+1;const label=[r.ticker,r.doc_type,r.section].filter(Boolean).join(' · ')||'Source';
    return <li key={n} id={sourceAnchor(prefix,n)} tabIndex="-1">
      <details>
        <summary>[{n}] {label}</summary>
        <blockquote>{r.content}</blockquote>
        {r.source_url?<SourceLink href={r.source_url} aria-label={`Open original document for source ${n}`}>Open original document</SourceLink>:r.source?<p>Document: {r.source}</p>:null}
      </details>
    </li>;})}</ol>;
}
