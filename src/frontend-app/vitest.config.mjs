import {defineConfig} from 'vitest/config';
import react from '@vitejs/plugin-react';
// `npm run test:ui:coverage` measures the React client (client/ and shared/) and fails below the thresholds.
export default defineConfig({plugins:[react()],test:{environment:'jsdom',include:['tests/ui/**/*.test.{js,jsx}'],setupFiles:['./tests/ui/setup.js'],
  coverage:{provider:'v8',include:['client/**/*.{js,jsx}','shared/**/*.mjs'],exclude:['client/main.jsx'],reporter:['text','html','json-summary','lcov'],
    reportsDirectory:'coverage-ui',thresholds:{lines:60,statements:60}}}});
