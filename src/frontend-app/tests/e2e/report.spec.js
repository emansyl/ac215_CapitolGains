const { test, expect } = require("@playwright/test");

async function control(request, settings = {}) {
  const response = await request.post(`${process.env.TEST_DOWNSTREAM_URL}/__control`, { data: settings });
  expect(response.ok()).toBeTruthy();
}
async function ticker(page, symbol) {
  await page.locator("#ticker-input").fill(symbol);
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.locator("#report-title")).toContainText(`(${symbol})`);
}
async function ask(page, question) {
  await page.locator("#ask-input").fill(question);
  await page.locator("#ask-form").getByRole("button", { name: "Ask", exact: true }).click();
}

test.beforeEach(async ({ page, request }) => {
  await control(request);
  await page.goto("/");
  await expect(page.locator("#report-title")).toContainText("Apple Fixture Inc.");
});

test("report loads, ticker changes, and financials show real backend fixture data", async ({ page }) => {
  await expect(page.locator("#kpis")).toContainText("$110.0B");
  await ticker(page, "MSFT");
  await expect(page.locator("#report-title")).toContainText("ms4-fixture-v1");
  await page.getByRole("button", { name: "Financials", exact: true }).click();
  await expect(page.locator("#financials")).toContainText("FY2025");
  await expect(page.locator("#financials")).toContainText("Revenue");
});

test("Congress shows matched trades with uncertainty and scanned-form markers", async ({ page }) => {
  await ticker(page, "MSFT");
  await page.getByRole("button", { name: "Congress", exact: true }).click();
  await expect(page.locator("#all-trades tr")).toHaveCount(4);
  await expect(page.locator("#congress-note")).toContainText("4 trades");
  await expect(page.locator("#all-trades tr.unsure")).toHaveCount(1);
  await expect(page.locator("#all-trades")).toContainText("scanned");
  await expect(page.locator("#all-trades a").first()).toHaveAttribute("href", "https://example.test/fixture-ptr");
});

test("Ask shows progress, sales-only statistics, an answer, and linked citations", async ({ page, request }) => {
  await ticker(page, "MSFT");
  await control(request, { delayMs: 200 });
  await ask(page, "Who sold Microsoft? Browser system test.");
  await expect(page.locator("#ask-form").getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
  await expect(page.locator("#ask-results")).toContainText("Searching and writing");
  await expect(page.locator(".trade-summary")).toContainText("2 sales of MSFT");
  await expect(page.locator("#ask-results .answer")).toContainText("Synthetic fixture answer");
  await expect(page.locator("#ask-results a").first()).toHaveAttribute("href", "https://example.test/MSFT/10k");
  await expect(page.locator("#ask-form").getByRole("button", { name: "Ask", exact: true })).toBeEnabled();
});

test("unsupported ticker shows an error and a valid ticker recovers", async ({ page }) => {
  await page.locator("#ticker-input").fill("TSLA");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.locator("#report-error")).toContainText("isn't one of the example stocks");
  await ticker(page, "MSFT");
  await expect(page.locator("#report-error")).toBeEmpty();
});

test("an unavailable LLM leaves facts and passages visible", async ({ page, request }) => {
  await control(request, { llmStatus: 503 });
  await ask(page, "Explain Apple revenue when the answer service is unavailable.");
  await expect(page.locator("#ask-results")).toContainText("answer model is unavailable");
  await expect(page.locator("#ask-results")).toContainText("exact numbers given to the model");
  await expect(page.locator("#ask-results a").first()).toBeVisible();
  await expect(page.locator("#ask-form").getByRole("button", { name: "Ask", exact: true })).toBeEnabled();
});

test("retrieval failure is visible and the next Ask request can recover", async ({ page, request }) => {
  await control(request, { embedStatus: 503 });
  await ask(page, "Apple revenue during an embedding outage.");
  await expect(page.locator("#ask-results")).toContainText("Search failed");
  await expect(page.locator("#ask-form").getByRole("button", { name: "Ask", exact: true })).toBeEnabled();
  await control(request);
  await ask(page, "Apple revenue after embedding service recovery.");
  await expect(page.locator("#ask-results .answer")).toContainText("Synthetic fixture answer");
});

test("an empty Congress result clears the previous company's rows and explains the empty state", async ({ page }) => {
  await ticker(page, "MSFT");
  await page.getByRole("button", { name: "Congress", exact: true }).click();
  await expect(page.locator("#all-trades tr")).toHaveCount(4);
  await ticker(page, "NVDA");
  await expect(page.locator("#all-trades tr")).toHaveCount(0);
  await expect(page.locator("#congress-note")).toContainText("No matched House trades");
});
