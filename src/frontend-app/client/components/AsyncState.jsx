import React from 'react';
export function AsyncState({resource,label,children}){
 if(resource.status==='loading') return <p role="status">Loading {label}…</p>;
 if(resource.status==='error') return <div role="alert"><p>{label}</p><button onClick={resource.retry}>Retry {label}</button></div>;
 return children(resource.data);
}
