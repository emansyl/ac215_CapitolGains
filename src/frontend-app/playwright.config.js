const { defineConfig, devices } = require("@playwright/test");

if (!process.env.TEST_BASE_URL || !process.env.TEST_DOWNSTREAM_URL) {
  throw new Error("Run scripts/run_system_tests.sh to start the isolated local browser stack.");
}

module.exports = defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1, // Tests deliberately change the local downstream fixture's failure mode.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30000,
  expect: { timeout: 10000 },
  reporter: [["list"], ["html", { open: "never" }], ["junit", { outputFile: "test-results/playwright.xml" }]],
  use: {
    baseURL: process.env.TEST_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
