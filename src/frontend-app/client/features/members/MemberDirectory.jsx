import React from 'react';
import {useResource} from '../../hooks/useResource';
import {getJson} from '../../api/http';
import {AsyncState} from '../../components/AsyncState';
export function MemberDirectory(){const resource=useResource('members',({signal})=>getJson('/api/members?limit=50&offset=0',{signal}));return <><h1 tabIndex="-1">House Members</h1><p>House members found in the loaded disclosures. This is not a current House roster.</p><AsyncState resource={resource} label="Trade data is temporarily unavailable. Try again.">{data=><p>{data.members.length?'Members':'No members found in the loaded disclosures.'}</p>}</AsyncState></>;}
