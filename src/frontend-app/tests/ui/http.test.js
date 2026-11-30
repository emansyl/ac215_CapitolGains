import {test,expect,vi} from 'vitest';
import {getJson,safeExternalUrl} from '../../client/api/http';
test('rejects unsafe external sources',()=>{for(const url of ['javascript:alert(1)','//evil.test','data:text/html,hi',null]) expect(safeExternalUrl(url)).toBeNull();expect(safeExternalUrl('https://sec.gov/a')).toBe('https://sec.gov/a');});
test('HTTP errors carry status and safe generic copy for HTML',async()=>{vi.stubGlobal('fetch',async()=>new Response('<h1>secret</h1>',{status:503}));await expect(getJson('/api/members')).rejects.toMatchObject({status:503,message:'Request failed (503).'});});
