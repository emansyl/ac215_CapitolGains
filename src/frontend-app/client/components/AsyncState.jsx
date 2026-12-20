import React from 'react';
// label: what failed (shown in the alert). loading: what is loading. The retry button reuses the resource's retry.
export function AsyncState({resource,label,loading='Loading…',children}){
 if(resource.status==='loading') return <p role="status" className="loading">{loading}</p>;
 if(resource.status==='error') return <div role="alert" className="error-state"><p>{resource.error?.code==='authentication_required'?'Your session has ended. Sign in again.':label}</p>{resource.error?.code==='authentication_required'?<a href="/login">Sign in</a>:<button type="button" onClick={resource.retry}>Try again</button>}</div>;
 return children(resource.data);
}
