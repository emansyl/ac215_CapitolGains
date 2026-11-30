// System tests: Chromium drives the real frontend image from docker-compose.ci.yml, whose /api routes reach a seeded
// pgvector Postgres and the downstream fixture (tests/fixtures/downstream.js). Run with scripts/run_system_tests.sh --all.
const { test, expect } = require("@playwright/test");

async function control(request, settings = {}) {
  const response = await request.post(`${process.env.TEST_DOWNSTREAM_URL}/__control`, { data: settings });
  expect(response.ok()).toBeTruthy();
}
async function ask(page, question) {
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
}

test.beforeEach(async ({ request }) => {
  await control(request);
});

test("the root lands on House Members, lists the loaded members, and the production build carries no demo marker", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/members$/);
  await expect(page.getByRole("heading", { level: 1, name: "House Members" })).toBeVisible();
  await expect(page.getByText("4 members found")).toBeVisible();
  await expect(page.locator("ul.member-rows li")).toHaveCount(4);
  await expect(page.getByText("Demo data · fixture-backed")).toHaveCount(0);
});

test("member -> recorded trades -> ticker link -> company report, with the real seeded numbers", async ({ page }) => {
  await page.goto("/members");
  await page.getByLabel("Member name").fill("Member One");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("1 member found")).toBeVisible();
  await page.locator("ul.member-rows .mr-name a").first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Fixture Member One" })).toBeFocused();
  await expect(page.getByText("1 recorded trade found")).toBeVisible();
  await expect(page.locator("table.trades tbody tr")).toHaveCount(1);
  await page.locator("table.trades tbody td:nth-child(2) a").first().click();
  await expect(page).toHaveURL(/\/companies\/MSFT\?tab=trades/);
  await expect(page.getByRole("heading", { name: "Matched ticker trades" })).toBeVisible();
  await expect(page.locator("table.trades tbody tr")).toHaveCount(4);
  await expect(page.getByText("Ticker match uncertain")).toHaveCount(1);
  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("Microsoft Fixture Corp. · FY2025 · Snapshot: ms4-fixture-v1")).toBeVisible();
  await expect(page.getByText("$110.0B", { exact: true }).first()).toBeVisible(); // KPI tile and chart label
  await page.getByRole("link", { name: "Financials" }).click();
  await expect(page.getByRole("table", { name: "Financial data" })).toContainText("110,000,000,000");
});

test("Ask streams an answer with computed trade facts and linked citations", async ({ page }) => {
  await page.goto("/companies/MSFT");
  await ask(page, "Who sold Microsoft?");
  await expect(page.locator(".facts summary", { hasText: "Computed facts" })).toBeVisible();
  await page.locator(".facts summary").click(); // facts are collapsed under the answer
  await expect(page.locator(".facts").getByText(/2 sales of MSFT/).first()).toBeVisible(); // facts and trade summary both carry it
  await expect(page.getByRole("heading", { name: "Source passages" })).toBeVisible();
  await expect(page.getByText("Answer complete.")).toBeVisible();
  await expect(page.getByTestId("answer-text")).toContainText("Synthetic fixture answer");
  await expect(page.getByRole("link", { name: "Source 1" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Computed facts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
});

test("an unavailable LLM is a visible, retryable failure that keeps the sources", async ({ page, request }) => {
  await control(request, { llmStatus: 503 });
  await page.goto("/companies/MSFT");
  await ask(page, "How did Microsoft revenue change?");
  await expect(page.getByText(/^Answer failed: The answer model is unavailable\./)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Source passages" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await control(request);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Answer complete.")).toBeVisible();
});

test("a retrieval outage is reported and the next question recovers", async ({ page, request }) => {
  await control(request, { embedStatus: 503 });
  await page.goto("/companies/AAPL");
  await ask(page, "Apple revenue during an embedding outage.");
  await expect(page.getByText(/^Answer failed: An upstream service is unavailable\./)).toBeVisible();
  await control(request);
  await ask(page, "Apple revenue after the embedding service recovered.");
  await expect(page.getByText("Answer complete.")).toBeVisible();
});

test("trade service outage shows an alert with Try again; recovery restores the directory", async ({ page, request }) => {
  await control(request, { tradeStatus: 503 });
  await page.goto("/members");
  await expect(page.getByRole("alert").filter({ hasText: "Trade data is temporarily unavailable." })).toBeVisible();
  await control(request);
  // The activity panel and the member list fail independently; each has its own Try again.
  await page.getByRole("alert").filter({ hasText: "Activity charts are unavailable" }).getByRole("button", { name: "Try again" }).click();
  await page.getByRole("alert").filter({ hasText: "Trade data is temporarily unavailable." }).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("4 members found")).toBeVisible();
  await expect(page.getByRole("heading", { name: "House trading activity" })).toBeVisible();
});

test("a ticker without a report keeps its trades, says the report is unavailable, and hides Ask", async ({ page }) => {
  await page.goto("/companies/TSLA?tab=trades");
  await expect(page.getByRole("heading", { name: "Financial report unavailable for this ticker" })).toBeVisible();
  await expect(page.getByText("No recorded trades in the loaded snapshot.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask" })).toHaveCount(0);
  await page.goto("/no/such/page");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
