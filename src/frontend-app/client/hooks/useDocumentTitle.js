import {useEffect} from 'react';
export const SITE='CapitolGains';
// One title per page ("NVDA company report · CapitolGains") so tabs, history and screen readers say where you are.
export function useDocumentTitle(title){
  useEffect(()=>{document.title=title?`${title} · ${SITE}`:SITE;},[title]);
}
