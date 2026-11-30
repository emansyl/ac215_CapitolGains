import React from 'react';
import {safeExternalUrl} from '../api/http';
export function SourceLink({href,children,...props}){const safe=safeExternalUrl(href);return safe?<a {...props} href={safe} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children} (link unavailable)</span>;}
