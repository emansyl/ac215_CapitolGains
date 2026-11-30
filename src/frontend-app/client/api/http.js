export class ApiError extends Error {
  constructor(status, code, message, details = {}) { super(message); this.name='ApiError'; Object.assign(this,{status,code,details}); }
}
export function safeExternalUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  try { const u=new URL(value); return ['http:','https:'].includes(u.protocol) ? u.href : null; } catch { return null; }
}
export async function getJson(path, {signal} = {}) {
  const response=await fetch(path,{signal,headers:{Accept:'application/json'}});
  let body; try {body=await response.json();} catch {throw new ApiError(response.status,'invalid_response',`Request failed (${response.status}).`);}
  if(!response.ok) throw new ApiError(response.status,body.code,body.error || `Request failed (${response.status}).`,body);
  return body;
}
