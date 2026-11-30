// Browser flows run against the built dist served by e2e/fixture-server.cjs (production createApp,
// fake upstreams over HTTP, demo_data:true). Run `npm run build` first. Tests share harness state
// (snapshot rotation, trade outage), so they run serially.
import {defineConfig, devices} from '@playwright/test';
const port = Number(process.env.E2E_PORT || 4173);
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', {open: 'never'}]] : 'list',
  use: {baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure', ...devices['Desktop Chrome']},
  webServer: {command: 'node e2e/fixture-server.cjs', url: `http://127.0.0.1:${port}/health`, reuseExistingServer: false,
    env: {E2E_PORT: String(port)}, stdout: 'ignore', stderr: 'pipe', timeout: 30000},
});
