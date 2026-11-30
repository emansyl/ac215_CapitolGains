import React from 'react';
import {test,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import App from '../../client/App';
import report from '../fixtures/report.json';
const empty={trades:[],members:[],total:0,returned:0,offset:0,limit:50,has_more:false,snapshot_version:'sha256:'+'a'.repeat(64)};
function mount(path){render(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);}
test('root opens directory with two primary destinations and no auto-selection',async()=>{vi.stubGlobal('fetch',async()=>Response.json(empty));mount('/');expect(await screen.findByRole('heading',{name:'House Members'})).toBeVisible();expect(screen.getByRole('navigation',{name:'Primary'}).querySelectorAll('a')).toHaveLength(2);expect(await screen.findByText('No members found in the loaded disclosures.')).toBeVisible();});
test('company report preserves metrics, financials and safe sources when trades fail',async()=>{vi.stubGlobal('fetch',async url=>url.includes('/report/')?Response.json(report):Response.json({error:'Unavailable'},{status:503}));mount('/companies/NVDA');expect(await screen.findByText('$215.9B')).toBeVisible();expect(screen.getByRole('link',{name:/SEC XBRL/})).toHaveAttribute('href',report.sources.xbrl);expect(await screen.findByText('Could not load matched trades')).toBeVisible();fireEvent.click(screen.getByRole('link',{name:'Financials'}));expect(await screen.findByRole('table',{name:'Financial data'})).toHaveTextContent('215,938,000,000');});
test('unsupported report never hides available trades',async()=>{vi.stubGlobal('fetch',async url=>url.includes('/report/')?Response.json({error:'missing'},{status:404}):Response.json({...empty,trades:[{row_id:'r_a',asset_text:'Tesla stock',ticker:'TSLA',trade_date:null,amount_range:null,txn_type:null}]}));mount('/companies/TSLA?tab=trades');expect(await screen.findByText('Financial report unavailable for this ticker')).toBeVisible();expect(await screen.findByText('Tesla stock')).toBeVisible();expect(screen.getByText('Date not reported')).toBeVisible();});
