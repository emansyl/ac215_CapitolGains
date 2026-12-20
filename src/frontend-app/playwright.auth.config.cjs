const {defineConfig,devices} = require('@playwright/test');
const port = Number(process.env.AUTH_E2E_PORT || 4175);
module.exports = defineConfig({
 testDir:'./e2e/auth', outputDir:'test-results/auth-artifacts', workers:1, forbidOnly:!!process.env.CI,
 reporter:[['list'],['html',{open:'never',outputFolder:'playwright-report/auth'}],['junit',{outputFile:'test-results/auth.xml'}]],
 use:{baseURL:`http://127.0.0.1:${port}`,trace:'retain-on-failure',screenshot:'only-on-failure',...devices['Desktop Chrome']},
 webServer:{command:'node e2e/fixture-server.cjs',url:`http://127.0.0.1:${port}/health`,reuseExistingServer:false,
  env:{E2E_PORT:String(port),E2E_SITE_AUTH:'1'},timeout:30000},
});
