// Story (b): a user opens a company and sees KPIs, YoY flags and congressional trades for that ticker only.
import fs from 'node:fs';
import {test, expect, given, when, then, and, resetAfterEach} from './support.mjs';
resetAfterEach();
const report = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/report.json', import.meta.url), 'utf8'));

test('Given the Companies view, when a user opens NVDA, then they see its KPIs, year-over-year flags and congressional trades in NVDA only', async ({page, request}) => {
  const trades = await (await request.get('/api/trades/NVDA?limit=500')).json();

  await given('the Companies view', async () => {
    await page.goto('/members');
    await page.getByRole('navigation', {name: 'Primary'}).getByRole('link', {name: 'Companies'}).click();
  });
  await when('the user picks NVDA', async () => {
    await page.getByLabel('Supported reports').getByRole('link', {name: 'NVDA'}).click();
    await expect(page.getByRole('heading', {level: 1, name: 'NVDA company report'})).toBeFocused();
    await expect(page).toHaveTitle('NVDA company report · CapitolGains');
  });
  await then('every KPI card shows its value and change from the computed report', async () => {
    const cards = page.locator('.metrics article');
    await expect(cards).toHaveCount(report.kpis.length);
    for (const [i, kpi] of report.kpis.entries()) {
      await expect(cards.nth(i).getByRole('heading')).toHaveText(`${kpi.label} (${kpi.fy})`);
      await expect(cards.nth(i).locator('strong')).toHaveText(kpi.value);
      await expect(cards.nth(i)).toContainText(`${kpi.change} vs prior year`);
    }
  });
  await and('the year-over-year flags are listed exactly', async () => {
    const flags = page.locator('section', {has: page.getByRole('heading', {name: 'Flags'})}).getByRole('listitem');
    await expect(flags).toHaveText(report.flags);
  });
  await and('the congressional trades are for NVDA only, and the count matches the trade records', async () => {
    await page.getByRole('navigation', {name: 'Company sections'}).getByRole('link', {name: 'Trades'}).click();
    await expect(page.getByRole('heading', {name: 'Member trading in NVDA'})).toBeVisible();
    await expect(page.getByText(`${trades.total} recorded trades found`)).toBeVisible();
    const tickers = await page.locator('table.trades tbody td[data-label="Ticker / asset"] a').allTextContents();
    expect(tickers.length).toBe(Math.min(50, trades.total));
    expect(new Set(tickers)).toEqual(new Set(['NVDA']));
  });
});
