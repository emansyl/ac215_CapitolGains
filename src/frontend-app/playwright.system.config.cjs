// System tests against the seeded Docker Compose stack (docker-compose.ci.yml): the real frontend image, a seeded
// pgvector Postgres and the deterministic downstream fixture. Started by scripts/run_system_tests.sh, which sets
// TEST_BASE_URL and TEST_DOWNSTREAM_URL. The fast fixture-server flows live in playwright.config.mjs.
const { defineConfig, devices } = require("@playwright/test");

if (!process.env.TEST_BASE_URL || !process.env.TEST_DOWNSTREAM_URL) {
  throw new Error("Run scripts/run_system_tests.sh --all to start the seeded test stack first.");
}

module.exports = defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1, // tests switch the downstream fixture's failure modes
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30000,
  expect: { timeout: 10000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report/system" }], ["junit", { outputFile: "test-results/system-playwright.xml" }]],
  use: {
    baseURL: process.env.TEST_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
  },
});
