import React from 'react';
import {test,expect,vi} from 'vitest';
import {render,screen,fireEvent,act,within,waitFor} from '@testing-library/react';
import {MemoryRouter,useNavigate} from 'react-router-dom';
import App from '../../client/App';
import {AskPanel} from '../../client/features/ask/AskPanel';
import context from '../fixtures/context.json';

const frame=(event,data)=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const encoder=new TextEncoder();

// Each fetch to /api/ask/stream gets a test-controlled stream; tests push frames explicitly.
function controlledStreams(){
  const streams=[];
  const requests=[];
  vi.stubGlobal('fetch',async(url,init)=>{
    if(!String(url).includes('/api/ask/stream'))return Response.json({error:'Unavailable in this test'},{status:503});
    requests.push(JSON.parse(init.body));
    let controller;
    const body=new ReadableStream({start(c){controller=c;}});
    const stream={
      send:(event,data)=>act(async()=>{try{controller.enqueue(encoder.encode(frame(event,data)));}catch{/* stream already cancelled */}}),
      fail:()=>act(async()=>{controller.error(new TypeError('network'));}),
      signal:init.signal,
    };
    streams.push(stream);
    return new Response(body,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
  });
  return {streams,requests};
}

function Nav(){const n=useNavigate();return <button onClick={()=>n('/members')}>Go elsewhere</button>;}
function mount(ui){return render(<MemoryRouter>{ui}<Nav/></MemoryRouter>);}
async function ask(question){
  fireEvent.change(screen.getByLabelText('Question'),{target:{value:question}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Ask'}));});
}

test('sources_before_text: sources arrive first, then the answer renders above them',async()=>{
  const {streams}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('How did NVIDIA revenue change?');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});
  expect(screen.getByRole('status')).toHaveTextContent('Retrieving sources');
  await s.send('context',context);
  expect(screen.getByText('Synthetic retrieval passage for deterministic tests.')).toBeInTheDocument();
  expect(screen.getByText(context.facts)).toBeInTheDocument();
  expect(screen.getByText('Computed facts',{selector:'summary'})).toBeVisible();
  expect(screen.getByRole('heading',{name:'Sources used'})).toBeVisible();
  expect(screen.queryByRole('heading',{name:'Generated answer'})).toBeNull();
  expect(screen.getByText(/Writing the answer/)).toBeVisible();
  expect(screen.getByText(/Sources: NVDA/)).toBeVisible();
  await s.send('status',{stage:'generating'});
  await s.send('delta',{text:'Revenue rose [1].'});
  const generated=screen.getByRole('heading',{name:'Generated answer'});
  expect(generated).toBeVisible();
  expect(screen.getByText(/Revenue rose/)).toBeVisible();
  expect(screen.queryByText(/Writing the answer/)).toBeNull();
  const sources=screen.getByRole('heading',{name:'Sources used'});
  expect(generated.compareDocumentPosition(sources)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('stop_preserves_partial_and_sources and Retry is offered',async()=>{
  const {streams}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('q');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});await s.send('context',context);await s.send('status',{stage:'generating'});
  await s.send('delta',{text:'Partial words'});
  expect(screen.getByRole('button',{name:'Ask'})).toBeDisabled();
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Stop'}));});
  expect(s.signal.aborted).toBe(true);
  expect(screen.getByRole('status')).toHaveTextContent('Stopped. This answer is incomplete.');
  expect(screen.getByText('Partial words')).toBeVisible();
  expect(screen.getByText('Synthetic retrieval passage for deterministic tests.')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Retry'})).toBeVisible();
  expect(screen.queryByRole('button',{name:'Stop'})).toBeNull();
});

test('interruption_not_complete: transport failure keeps partial text and says so',async()=>{
  const {streams}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('q');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});await s.send('context',context);await s.send('status',{stage:'generating'});
  await s.send('delta',{text:'Half an answer'});
  await s.fail();
  await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('Connection interrupted. Partial answer shown.'));
  expect(screen.getByText('Half an answer')).toBeVisible();
  expect(screen.queryByText(/Complete/)).toBeNull();
  expect(screen.getByRole('button',{name:'Retry'})).toBeVisible();
});

test('retry_replaces_not_appends and old attempt cannot append',async()=>{
  const {streams,requests}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('Original question');
  const first=streams[0];
  await first.send('status',{stage:'retrieving'});await first.send('context',context);await first.send('status',{stage:'generating'});
  await first.send('delta',{text:'Old text'});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Stop'}));});
  fireEvent.change(screen.getByLabelText('Question'),{target:{value:'Edited but not submitted'}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Retry'}));});
  expect(requests).toEqual([{query:'Original question',ticker:'NVDA'},{query:'Original question',ticker:'NVDA'}]);
  const second=streams[1];
  await second.send('status',{stage:'retrieving'});await second.send('context',context);await second.send('status',{stage:'generating'});
  await second.send('delta',{text:'New text'});
  expect(screen.queryByText(/Old text/)).toBeNull();
  expect(screen.getByText('New text')).toBeVisible();
  expect(screen.getByText('Original question')).toBeVisible();
});

test('done_replaces_normalized_text and citations become inert anchors',async()=>{
  const {streams}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('q');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});await s.send('context',context);await s.send('status',{stage:'generating'});
  await s.send('delta',{text:'**Revenue** rose'});
  await s.send('done',{answer:'Revenue rose [1] per facts [F]; bogus [9] <img src=x onerror=alert(1)>',cached:false});
  expect(screen.getByRole('status')).toHaveTextContent('Answer complete');
  expect(screen.queryByText(/\*\*/)).toBeNull();
  const answer=screen.getByTestId('answer-text');
  expect(within(answer).getByRole('link',{name:'[1] Source 1'})).toHaveAttribute('href',expect.stringMatching(/^#/));
  expect(within(answer).getByRole('link',{name:'[F] Computed facts'})).toBeVisible();
  expect(within(answer).queryByRole('link',{name:'[9] Source 9'})).toBeNull();
  expect(answer).toHaveTextContent('[9]');
  expect(answer.querySelector('img')).toBeNull();
  expect(screen.queryByRole('button',{name:'Stop'})).toBeNull();
  expect(screen.getByRole('button',{name:'Ask'})).toBeEnabled();
});

test('no_sources_not_blank_card',async()=>{
  const {streams}=controlledStreams();
  mount(<AskPanel ticker="NVDA"/>);
  await ask('q');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});
  await s.send('context',{...context,facts:null,results:[]});
  await s.send('error',{code:'no_sources',message:'No sources found.',retryable:false});
  expect(screen.getByRole('status')).toHaveTextContent('No matching sources were found for this question.');
  expect(screen.queryByRole('heading',{name:'Generated answer'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Retry'})).toBeNull();
});

test('route_change_ignores_late_delta and clears route-local result',async()=>{
  const {streams}=controlledStreams();
  render(<MemoryRouter initialEntries={['/companies/NVDA']}><App/><Nav/></MemoryRouter>);
  await ask('q');
  const s=streams[0];
  await s.send('status',{stage:'retrieving'});await s.send('context',context);await s.send('status',{stage:'generating'});
  await s.send('delta',{text:'Before navigation'});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Go elsewhere'}));});
  expect(s.signal.aborted).toBe(true);
  await s.send('delta',{text:'late'});
  expect(screen.queryByText(/Before navigation|late/)).toBeNull();
});

test('member_ask_no_hidden_company_scope',async()=>{
  const {requests}=controlledStreams();
  const id='m_'+'a'.repeat(64);
  render(<MemoryRouter initialEntries={['/companies/NVDA','/members/'+id]} initialIndex={1}><App/></MemoryRouter>);
  const disclosure=screen.getByText('Ask about company filings').closest('details');
  expect(disclosure).not.toBeNull();
  expect(within(disclosure).getByText('Answers use available company sources. They are not filtered to this member or these trade filters.')).toBeInTheDocument();
  expect(screen.queryByText(/Ask about Synthetic|Ask about this member/)).toBeNull();
  fireEvent.click(within(disclosure).getByText('Ask about company filings'));
  await ask('What did NVIDIA report?');
  expect(requests).toEqual([{query:'What did NVIDIA report?'}]);
});

test('company ask names ticker and sends it explicitly',async()=>{
  const {requests}=controlledStreams();
  render(<MemoryRouter initialEntries={['/companies/AAPL']}><App/></MemoryRouter>);
  expect(screen.getByRole('heading',{name:'Ask about AAPL filings'})).toBeVisible();
  await ask('Margins?');
  expect(requests).toEqual([{query:'Margins?',ticker:'AAPL'}]);
});
