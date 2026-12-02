'use strict';
// Loads openapi.yaml once. A missing or unparsable spec disables /api/openapi.json instead of failing startup.
const fs = require('node:fs');
const path = require('node:path');
const SPEC = path.join(__dirname, '..', 'openapi.yaml');
function loadOpenApi(file = SPEC) {
  try {
    const spec = require('yaml').parse(fs.readFileSync(file, 'utf8'));
    return spec && typeof spec === 'object' && typeof spec.openapi === 'string' ? spec : null;
  } catch {
    return null;
  }
}
module.exports = {loadOpenApi, SPEC};
