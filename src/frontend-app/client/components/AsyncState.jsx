import React from 'react';
// label: what failed (shown in the alert). loading: what is loading. The retry button reuses the resource's retry.
export function AsyncState({resource,label,loading='Loading…',children}){
 if(resource.status==='loading') return <p role="status" className="loading">{loading}</p>;
 if(resource.status==='error') return <div role="alert" className="error-state"><p>{label}</p><button type="button" onClick={resource.retry}>Try again</button></div>;
 return children(resource.data);
}
