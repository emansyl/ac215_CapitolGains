#!/usr/bin/env node
// Secrets enter over stdin; redirect stdout to a private file or capture it in a shell variable.
const fs = require('node:fs');
const {makeConfig,createSessionCodec} = require('../server/site-auth.cjs');
try {
 const input = fs.readFileSync(0,'utf8');
 if(process.argv[2] === 'create') process.stdout.write(JSON.stringify(makeConfig(input)));
 else if(process.argv[2] === 'token') process.stdout.write(createSessionCodec(JSON.parse(input)).issueToken(600));
 else throw Error('Usage: site-auth-config.cjs create|token (input on stdin)');
} catch(error) { console.error(error.message); process.exitCode=1; }
