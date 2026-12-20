import React,{useEffect,useState} from 'react';
import {Routes,Route,Navigate,NavLink,Link,useLocation} from 'react-router-dom';
import {MemberDirectory} from './features/members/MemberDirectory';
import {MemberDetail} from './features/members/MemberDetail';
import {CompanyPage} from './features/companies/CompanyPage';
import {useDocumentTitle} from './hooks/useDocumentTitle';
// Fixture harnesses set demo_data; captures must then carry a visible marker. Production config is always false.
function usePublicConfig(){const [config,setConfig]=useState({});useEffect(()=>{const c=new AbortController();fetch('/api/config',{signal:c.signal,headers:{Accept:'application/json'}}).then(r=>r.ok?r.json():null).then(b=>setConfig(b||{})).catch(()=>{});return()=>c.abort();},[]);return config;}
function NotFound(){useDocumentTitle('Page not found');return <><h1 tabIndex="-1">Page not found</h1><p>There is no page at this address.</p><Link to="/members">Go to House Members</Link></>;}
export default function App(){
 const location=useLocation();const config=usePublicConfig();const demo=config.demo_data===true;
 // Move focus to the new page's heading on navigation, so keyboard and screen-reader users start at the top of it.
 // Skipped on the first render: a fresh page load keeps the browser's own focus (and the skip link first in tab order).
 const [first,setFirst]=useState(true);
 useEffect(()=>{if(first){setFirst(false);return;}document.querySelector('main h1')?.focus();},[location.pathname]);
 return <><a className="skip" href="#content">Skip to content</a><header><Link className="brand" to="/members" aria-label="CapitolGains home">Capitol<span>Gains</span></Link>{demo&&<strong className="demo-badge" role="status">Demo data · fixture-backed</strong>}<nav aria-label="Primary"><NavLink to="/members">House Members</NavLink><NavLink to="/companies">Companies</NavLink></nav>{config.auth_enabled&&<form action="/auth/logout" method="post"><button type="submit">Sign out</button></form>}</header><main id="content" tabIndex="-1"><Routes><Route path="/" element={<Navigate to="/members" replace/>}/><Route path="/members" element={<MemberDirectory/>}/><Route path="/members/:id" element={<MemberDetail key={location.pathname}/>}/><Route path="/companies" element={<Navigate to="/companies/AAPL" replace/>}/><Route path="/companies/:ticker" element={<CompanyPage key={location.pathname}/>}/><Route path="*" element={<NotFound/>}/></Routes></main><footer>Disclosure records and company filings · Amounts are reported ranges. Not investment advice.</footer></>;}
