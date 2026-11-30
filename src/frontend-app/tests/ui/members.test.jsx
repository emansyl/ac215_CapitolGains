import React from 'react';
import {test,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,act} from '@testing-library/react';
import {MemoryRouter,useLocation,useNavigate} from 'react-router-dom';
import App from '../../client/App';
const id='m_'+'a'.repeat(64), version='sha256:'+'b'.repeat(64);
const member={id,name:'Synthetic Alex Example',state_district:'ZZ-01'};
const page={total:51,returned:50,offset:0,limit:50,has_more:true,snapshot_version:version,predictions_version:'fixture'};
function Location(){const l=useLocation(),n=useNavigate();return <><output aria-label="Location">{l.pathname+l.search}</output><button onClick={()=>n(-1)}>Browser Back</button></>;}
function mount(path='/members'){render(<MemoryRouter initialEntries={[path]}><App/><Location/></MemoryRouter>);}
function response(url){if(url.includes('/trades'))return {...page,member,trades:[{row_id:'r_1',asset_text:'Unmatched asset',ticker:null,member:member.name,txn_type:null,amount_range:null,trade_date:null,filing_url:'javascript:alert(1)',unsure:true,ocr:true}]};return {...page,members:[{...member,trade_count:3,latest_trade_date:'2026-10-02'}]};}
test('directory links use server ids and Back restores submitted search and page',async()=>{vi.stubGlobal('fetch',async url=>Response.json(response(url)));mount();fireEvent.change(screen.getByLabelText('Member name'),{target:{value:'Alex'}});fireEvent.submit(screen.getByRole('button',{name:'Search'}).closest('form'));await screen.findByRole('link',{name:/Synthetic Alex/});fireEvent.click(screen.getByRole('button',{name:'Next'}));await waitFor(()=>expect(screen.getByLabelText('Location')).toHaveTextContent('offset=50'));fireEvent.click(await screen.findByRole('link',{name:/Synthetic Alex/}));expect(await screen.findByRole('heading',{name:member.name})).toHaveFocus();fireEvent.click(screen.getByRole('link',{name:'Back to House Members'}));expect(screen.getByLabelText('Location')).toHaveTextContent('query=Alex');expect(screen.getByLabelText('Location')).toHaveTextContent('offset=50');expect(screen.getByLabelText('Member name')).toHaveValue('Alex');});
test('direct member, uncertain rows and unsafe links retain truthful unknowns',async()=>{vi.stubGlobal('fetch',async url=>Response.json(response(url)));mount('/members/'+id);expect(await screen.findByText('Unmatched asset')).toBeVisible();expect(screen.getByRole('link',{name:'Back to House Members'})).toHaveAttribute('href','/members');expect(screen.getAllByText('Not reliably extracted — view filing')).toHaveLength(1);expect(screen.getAllByText('Type unclear').length).toBeGreaterThan(0);expect(screen.getByText('Ticker match uncertain')).toBeVisible();expect(screen.getByText('Scanned filing')).toBeVisible();expect(document.querySelector('[href^="javascript:"]')).toBeNull();});
test('filters reset offset/version and keep focus; snapshot conflicts retain filters',async()=>{let conflicted=false;vi.stubGlobal('fetch',async url=>{if(url.includes('offset=50')&&!conflicted){conflicted=true;return Response.json({error:'changed',snapshot_version:'sha256:'+'c'.repeat(64)},{status:409});}return Response.json(response(url));});mount(`/members/${id}?kind=buy&offset=50&version=${version}`);expect(await screen.findByText('The trade dataset changed. Showing the first page of the new snapshot.')).toBeVisible();expect(screen.getByLabelText('Location')).toHaveTextContent('kind=buy');await screen.findByText('Unmatched asset');const kind=screen.getByLabelText('Transaction type');kind.focus();fireEvent.change(kind,{target:{value:'sell'}});fireEvent.click(screen.getByRole('button',{name:'Apply filters'}));await waitFor(()=>expect(screen.getByLabelText('Location')).toHaveTextContent('kind=sell'));expect(screen.getByLabelText('Location')).not.toHaveTextContent('version=');});
test('malformed paging resets visibly before fetching',async()=>{const urls=[];vi.stubGlobal('fetch',async url=>{urls.push(url);return Response.json(response(url));});mount('/members?offset=-2&version=garbage');expect(await screen.findByText(/Invalid URL parameters/)).toBeVisible();await screen.findByRole('link',{name:/Synthetic Alex/});expect(urls.every(u=>!u.includes('-2')&&!u.includes('garbage'))).toBe(true);});
test('out of order member request cannot replace next member data',async()=>{let resolve;vi.stubGlobal('fetch',url=>url.includes('/trades')?Promise.resolve(Response.json({...page,trades:[]})):new Promise(r=>resolve=r));mount();await act(async()=>{});fireEvent.click(screen.getByRole('link',{name:'Companies'}));await screen.findByRole('heading',{name:'AAPL company report'});await act(async()=>resolve(Response.json(response('/members'))));expect(screen.queryByText(member.name)).not.toBeInTheDocument();});
const activity={totals:{trades:10,members:2,buy:4,sell:3,exchange:0,unclear:3},window:{from:'2025-01',to:'2026-12',today:'2026-11-30'},
 monthly:Array.from({length:24},(_,i)=>({month:`${2025+Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}`,buy:i===22?4:0,sell:i===22?3:0,exchange:0,unclear:i===21?3:0})),
 top_tickers:[{ticker:'NVDA',asset:'NVIDIA',buy:2,sell:1,exchange:0,unclear:0,total:3},{ticker:'ZZZZ',asset:'Other',buy:0,sell:0,exchange:0,unclear:1,total:1}],
 recent:[{row_id:'r_9',member_id:id,member:member.name,state_district:'ZZ-01',ticker:'NVDA',asset_text:'NVIDIA Corp',txn_type:'P',amount_range:'$1,001 - $15,000',trade_date:'2026-11-02',filing_url:'https://example.invalid/f.pdf'}],
 undated:0,snapshot_version:version};
test('directory shows buy/sell activity, top tickers and latest trades; sort is in the URL',async()=>{
 const urls=[];vi.stubGlobal('fetch',async url=>{urls.push(url);return Response.json(url.includes('/api/activity')?activity:response(url));});mount();
 expect(await screen.findByRole('heading',{name:'House trading activity'})).toBeVisible();
 expect(screen.getByText('10 disclosed trades by 2 members')).toBeVisible();
 expect(screen.getByRole('img',{name:'4 buys, 3 sells, 3 type unclear'})).toBeInTheDocument();
 expect(screen.getByRole('group',{name:/Trades per month/})).toBeInTheDocument();
 expect(screen.getByLabelText(/Nov 2026: 7 trades — 4 buys, 3 sells/)).toBeInTheDocument();
 expect(screen.getByRole('link',{name:'NVDA'})).toHaveAttribute('href','/companies/NVDA?tab=trades');
 expect(screen.queryByRole('link',{name:'ZZZZ'})).toBeNull();
 const feed=screen.getByRole('heading',{name:'Latest disclosed trades'}).closest('section');
 expect(feed).toHaveTextContent('Nov 2, 2026');expect(feed).toHaveTextContent('Buy');
 expect(urls.some(u=>u.includes('/api/members?')&&u.includes('sort=recent'))).toBe(true);
 fireEvent.click(screen.getByLabelText('Most trades'));
 await waitFor(()=>expect(screen.getByLabelText('Location')).toHaveTextContent('sort=trades'));
 await waitFor(()=>expect(urls.some(u=>u.includes('sort=trades'))).toBe(true));
});
test('activity failure never blocks the member list',async()=>{
 vi.stubGlobal('fetch',async url=>url.includes('/api/activity')?Response.json({error:'down'},{status:503}):Response.json(response(url)));mount();
 expect(await screen.findByText(/Activity charts are unavailable right now/)).toBeVisible();
 expect(await screen.findByRole('link',{name:/Synthetic Alex/})).toBeVisible();
});
