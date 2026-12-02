// Regression tests for client bug and UX fixes: request timeouts and malformed bodies, document titles, focus after
// navigation, client-side brand link, canonical ticker URLs, no trade refetch on tab switch, visible trade stats.
import React from 'react';
import {test,expect,vi} from 'vitest';
import {render,screen,fireEvent,act,waitFor} from '@testing-library/react';
import {MemoryRouter,useLocation} from 'react-router-dom';
import App from '../../client/App';
import {AskPanel} from '../../client/features/ask/AskPanel';
import {getJson} from '../../client/api/http';
import report from '../fixtures/report.json';
import context from '../fixtures/context.json';

const id='m_'+'a'.repeat(64),version='sha256:'+'b'.repeat(64);
const page={total:1,returned:1,offset:0,limit:50,has_more:false,snapshot_version:version};
const member={id,name:'Synthetic Alex Example',state_district:'ZZ-01'};
function api(url){
  if(url.includes('/report/'))return url.includes('NVDA')?Response.json(report):Response.json({error:'missing',code:'not_found',retryable:false},{status:404});
  if(url.includes('/api/members/'))return Response.json({...page,member,trades:[]});
  if(url.includes('/api/members'))return Response.json({...page,members:[{...member,trade_count:1,latest_trade_date:'2026-10-01'}]});
  if(url.includes('/api/trades/'))return Response.json({...page,ticker:'NVDA',count:0,trades:[]});
  return Response.json({error:'Unavailable'},{status:503});
}
function Where(){const l=useLocation();return <output aria-label="Location">{l.pathname+l.search}</output>;}
const mount=path=>render(<MemoryRouter initialEntries={[path]}><App/><Where/></MemoryRouter>);

test('getJson times out instead of spinning forever, and reports network failures',async()=>{
  vi.stubGlobal('fetch',(url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason))));
  await expect(getJson('/api/members',{timeoutMs:20})).rejects.toMatchObject({code:'timeout',message:'The request timed out. Try again.'});
  vi.stubGlobal('fetch',async()=>{throw new TypeError('Failed to fetch');});
  await expect(getJson('/api/members')).rejects.toMatchObject({code:'network'});
  // A caller's own abort (navigation) stays an abort, not a timeout.
  const c=new AbortController();vi.stubGlobal('fetch',(url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')))));
  const pending=getJson('/x',{signal:c.signal});c.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});
});

test('getJson rejects null/array bodies instead of handing them to views, and never crashes on a null error body',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(null));
  await expect(getJson('/api/members')).rejects.toMatchObject({code:'invalid_response'});
  vi.stubGlobal('fetch',async()=>Response.json([1,2]));
  await expect(getJson('/api/members')).rejects.toMatchObject({code:'invalid_response'});
  vi.stubGlobal('fetch',async()=>Response.json(null,{status:502}));
  await expect(getJson('/api/members')).rejects.toMatchObject({status:502,message:'Request failed (502).'});
});

test('every page sets its own document title',async()=>{
  vi.stubGlobal('fetch',async url=>api(url));
  const {unmount}=mount('/members');
  await waitFor(()=>expect(document.title).toBe('House Members · CapitolGains'));unmount();
  const second=mount('/members/'+id);
  await waitFor(()=>expect(document.title).toBe('Synthetic Alex Example: recorded trades · CapitolGains'));second.unmount();
  const third=mount('/companies/NVDA');
  await waitFor(()=>expect(document.title).toBe('NVDA company report · CapitolGains'));third.unmount();
  const fourth=mount('/companies/TSLA');
  await waitFor(()=>expect(document.title).toBe('TSLA trades · CapitolGains'));fourth.unmount();
  mount('/no/such/page');
  await waitFor(()=>expect(document.title).toBe('Page not found · CapitolGains'));
});

test('navigation moves focus to the new page heading; the brand link stays in the app',async()=>{
  vi.stubGlobal('fetch',async url=>api(url));
  mount('/companies/NVDA');
  await screen.findByRole('heading',{level:1,name:'NVDA company report'});
  // The brand is a router link: no full page reload, and the directory heading takes focus.
  fireEvent.click(screen.getByRole('link',{name:'CapitolGains home'}));
  expect(screen.getByLabelText('Location')).toHaveTextContent('/members');
  await waitFor(()=>expect(screen.getByRole('heading',{level:1,name:'House Members'})).toHaveFocus());
  fireEvent.click(screen.getByRole('link',{name:'Companies'}));
  await waitFor(()=>expect(screen.getByRole('heading',{level:1,name:'AAPL trades'})).toHaveFocus());
});

test('404 page heading is focusable and offers a way back',async()=>{
  vi.stubGlobal('fetch',async url=>api(url));
  mount('/nope');
  const heading=screen.getByRole('heading',{name:'Page not found'});
  expect(heading).toHaveAttribute('tabindex','-1');
  expect(screen.getByRole('link',{name:'Go to House Members'})).toHaveAttribute('href','/members');
});

test('a lower-case ticker URL redirects to the canonical page with Ask available',async()=>{
  vi.stubGlobal('fetch',async url=>api(url));
  mount('/companies/nvda?tab=trades');
  expect(await screen.findByRole('heading',{level:1,name:'NVDA company report'})).toBeVisible();
  expect(screen.getByLabelText('Location')).toHaveTextContent('/companies/NVDA?tab=trades');
  expect(screen.getByRole('button',{name:'Ask'})).toBeInTheDocument();
  expect(screen.queryByText(/questions are unavailable here/)).toBeNull();
});

test('switching report tabs does not refetch or blank the trade list, and keeps the kind filter',async()=>{
  const urls=[];vi.stubGlobal('fetch',async url=>{urls.push(url);return api(url);});
  mount('/companies/NVDA?kind=sell');
  await screen.findByText(/recorded trades? found/);
  const before=urls.filter(u=>u.startsWith('/api/trades/')).length;
  fireEvent.click(screen.getByRole('link',{name:'Financials'}));
  expect(await screen.findByRole('table',{name:'Financial data'})).toBeVisible();
  expect(screen.getByText(/recorded trades? found/)).toBeVisible();
  expect(screen.queryByText('Loading matched trades…')).toBeNull();
  expect(urls.filter(u=>u.startsWith('/api/trades/')).length).toBe(before);
  // The tab links keep the kind filter.
  expect(screen.getByLabelText('Location')).toHaveTextContent('kind=sell');
  expect(screen.getByLabelText('Location')).toHaveTextContent('tab=financials');
  expect(screen.getByRole('radio',{name:'Sells'})).toBeChecked();
});

test('a rate-limited question shows a friendly wait message with the server delay, and Retry',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json({error:'Too many questions in a short time. Wait 42 seconds and try again.',code:'rate_limited',retryable:true},{status:429,headers:{'Retry-After':'42'}}));
  render(<MemoryRouter><AskPanel ticker="NVDA"/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Question'),{target:{value:'How did NVIDIA revenue change?'}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Ask'}));});
  expect(await screen.findByText(/asking quickly\. Please wait 42 seconds, then press Retry\./)).toBeVisible();
  expect(screen.getByRole('button',{name:'Retry'})).toBeVisible();
});

test('trade questions show the computed stats visibly, before the generated answer',async()=>{
  let controller;
  vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({start(c){controller=c;}}),{headers:{'Content-Type':'text/event-stream'}}));
  render(<MemoryRouter><AskPanel ticker="MSFT"/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Question'),{target:{value:'Who sold MSFT?'}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Ask'}));});
  const send=(event,data)=>act(async()=>{controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));});
  const summary='House members reported 1 sale of MSFT on 2026-10-02, totaling $15K to $50K.';
  await send('status',{stage:'retrieving'});
  await send('context',{...context,tickers:['MSFT'],facts:`House trades in MSFT (all matched trade reports):\n${summary}`,trade_summary:summary});
  const stats=screen.getByTestId('trade-summary');
  expect(stats).toBeVisible();
  expect(stats).toHaveTextContent(summary);
  await send('status',{stage:'generating'});
  await send('delta',{text:'The 10-K describes the cloud business [1].'});
  const answer=screen.getByTestId('answer-text');
  expect(stats.compareDocumentPosition(answer)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // The authoritative done text (after server guardrails) replaces whatever streamed.
  await send('done',{answer:'The 10-K describes the cloud business [1].',cached:false});
  expect(screen.getByRole('link',{name:'[1] Source 1'})).toBeVisible();
});
