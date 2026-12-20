// Browser tests run against the built dist served by e2e/fixture-server.cjs (production createApp, fake upstreams
// over HTTP, demo_data:true). Run `npm run build` first. Tests share harness state (snapshot rotation, outages), so
// they run serially. Two projects, reported separately:
//   flows       e2e/*.spec.mjs: user flows, streaming, accessibility (axe), responsive layout   (npm run test:e2e:flows)
//   acceptance  e2e/acceptance/*.spec.mjs: one user story per file, Given/When/Then titles      (npm run test:acceptance)
// `npm run test:e2e` runs both.
import {defineConfig, devices} from '@playwright/test';
const port = Number(process.env.E2E_PORT || 4173);
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['list'], ['html', {open: 'never'}], ['junit', {outputFile: process.env.PLAYWRIGHT_JUNIT_OUTPUT_FILE || 'test-results/playwright.xml'}]]
    : 'list',
  use: {baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure', ...devices['Desktop Chrome']},
  projects: [
    {name: 'flows', testIgnore: ['**/acceptance/**','**/auth/**']},
    {name: 'acceptance', testDir: 'e2e/acceptance', testMatch: /\.spec\.mjs$/},
  ],
  webServer: {command: 'node e2e/fixture-server.cjs', url: `http://127.0.0.1:${port}/health`, reuseExistingServer: false,
    env: {E2E_PORT: String(port)}, stdout: 'ignore', stderr: 'pipe', timeout: 30000},
});
