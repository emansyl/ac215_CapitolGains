// Accessibility: axe-core (WCAG 2.1 A/AA rules) finds no serious or critical violations on the members page,
// a member's detail page, the company page and the Ask panel with a finished, cited answer (passages expanded).
import {test, expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function audit(page, label) {
  const {violations} = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  // Minor/moderate findings are reported (not failed) so they stay visible in the run log.
  test.info().annotations.push({type: 'axe', description: `${label}: ${violations.map(v => `${v.id} (${v.impact})`).join(', ') || 'no violations'}`});
  const blocking = violations.filter(v => ['serious', 'critical'].includes(v.impact));
  const summary = blocking.map(v => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join('\n  ')}`).join('\n');
  expect(blocking, `${label}\n${summary}`).toEqual([]);
}

test('members directory has no serious or critical axe violations', async ({page}) => {
  await page.goto('/members');
  await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
  await expect(page.getByRole('heading', {name: 'House trading activity'})).toBeVisible();
  await audit(page, '/members');
});

test('member detail has no serious or critical axe violations', async ({page}) => {
  await page.goto('/members?query=Synthetic%20Alex%20Example');
  await page.locator('ul.member-rows li', {hasText: 'ZZ-01'}).locator('.mr-name a').click();
  await expect(page.locator('table.trades tbody tr').first()).toBeVisible();
  await page.getByText('Ask about company filings').click();
  await audit(page, 'member detail');
});

test('company page (overview, financials, trades) has no serious or critical axe violations', async ({page}) => {
  for (const tab of ['overview', 'financials', 'trades']) {
    await page.goto(`/companies/NVDA?tab=${tab}`);
    await expect(page.getByText(/recorded trades found/)).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Member trading in NVDA'})).toBeVisible();
    await audit(page, `/companies/NVDA?tab=${tab}`);
  }
});

test('Ask panel with a complete cited answer has no serious or critical axe violations', async ({page}) => {
  await page.goto('/companies/MSFT');
  await page.getByLabel('Question').fill('Who sold MSFT?');
  await page.getByRole('button', {name: 'Ask', exact: true}).click();
  await expect(page.getByText('Answer complete.')).toBeVisible({timeout: 30000});
  for (const summary of await page.locator('.answer details > summary').all()) await summary.click();
  await audit(page, 'Ask panel');
});

test('page not found has no serious or critical axe violations', async ({page}) => {
  await page.goto('/no/such/page');
  await expect(page.getByRole('heading', {name: 'Page not found'})).toBeVisible();
  await audit(page, '404');
});
