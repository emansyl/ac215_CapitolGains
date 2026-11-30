import {test, expect} from '@playwright/test';

const control = (request, path) => request.post(path);
test.afterEach(async ({request}) => { await control(request, '/__test/trades/up'); });

test('root lands on House Members with demo marker and no auto-selection', async ({page}) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/members$/);
  await expect(page.getByRole('heading', {level: 1, name: 'House Members'})).toBeVisible();
  await expect(page.getByText('Demo data · fixture-backed')).toBeVisible();
  await expect(page.getByText('This is not a current House roster.', {exact: false})).toBeVisible();
  await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
  await expect(page.getByRole('heading', {level: 1})).toHaveCount(1);
});

test('search -> member -> filtered trades -> company report -> Back restores filters', async ({page}) => {
  await page.goto('/members');
  await page.getByLabel('Member name').fill('Alex');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect(page).toHaveURL(/query=Alex/);
  // Same disclosed name, different districts: separate disclosure groups, never merged.
  await expect(page.locator('ul.member-rows li')).toHaveCount(3);
  const card = page.locator('ul.member-rows li', {hasText: 'ZZ-01'});
  const name = await card.locator('.mr-name a').textContent();
  await card.locator('.mr-name a').click();
  await expect(page.getByRole('heading', {level: 1, name})).toBeFocused();
  await expect(page.getByText('3 recorded trades found')).toBeVisible();
  await page.getByLabel('Ticker').fill('nvda');
  await page.getByRole('button', {name: 'Apply filters'}).click();
  await expect(page).toHaveURL(/ticker=NVDA/);
  await expect(page.getByText('2 recorded trades found')).toBeVisible();
  // Exact duplicate disclosures are both kept.
  await expect(page.locator('table.trades tbody tr')).toHaveCount(2);
  for (const link of await page.locator('table.trades tbody td:nth-child(2) a').allTextContents()) expect(link).toBe('NVDA');
  await page.locator('table.trades tbody td:nth-child(2) a').first().click();
  await expect(page).toHaveURL(/\/companies\/NVDA\?tab=trades/);
  await expect(page.getByRole('heading', {name: 'Matched ticker trades'})).toBeVisible();
  await page.getByRole('link', {name: 'Overview'}).click();
  await expect(page.getByText('$215.9B').first()).toBeVisible();
  await page.goBack(); await page.goBack();
  await expect(page).toHaveURL(/ticker=NVDA/);
  await expect(page.getByLabel('Ticker')).toHaveValue('NVDA');
  await page.goBack(); await page.goBack();
  await expect(page).toHaveURL(/\/members\?query=Alex/);
  await expect(page.getByLabel('Member name')).toHaveValue('Alex');
});

test('direct deep links load built assets; unknown API stays JSON 404', async ({page, request}) => {
  await page.goto('/members');
  const href = await page.locator('ul.member-rows .mr-name a').first().getAttribute('href');
  const direct = await page.goto(href);
  expect(direct.status()).toBe(200);
  await expect(page.getByRole('link', {name: 'Back to House Members'})).toHaveAttribute('href', '/members');
  await expect(page.getByText(/recorded trades? found/)).toBeVisible();
  const api = await request.get('/api/does-not-exist', {headers: {Accept: 'text/html'}});
  expect(api.status()).toBe(404);
  expect((await api.json()).code).toBe('not_found');
  const missing = await request.get('/assets/missing.js');
  expect(missing.status()).toBe(404);
  const page404 = await page.goto('/no/such/page');
  expect(page404.status()).toBe(404);
  await expect(page.getByRole('heading', {name: 'Page not found'})).toBeVisible();
});

test('trade-only company keeps trades, explains missing report, hides Ask', async ({page}) => {
  await page.goto('/companies/TSLA?tab=trades');
  await expect(page.getByRole('heading', {name: 'Financial report unavailable for this ticker'})).toBeVisible();
  await expect(page.getByRole('heading', {level: 1})).toHaveText('TSLA trades');
  await expect(page.getByRole('navigation', {name: 'Company sections'})).toHaveCount(0);
  await expect(page.locator('table.trades tbody tr').first()).toBeVisible();
  await expect(page.getByText(/questions are unavailable here/)).toBeVisible();
  await expect(page.getByRole('button', {name: 'Ask'})).toHaveCount(0);
});

test('paging carries the snapshot version; a replaced snapshot resets to page one', async ({page, request}) => {
  await page.goto('/members');
  await page.getByRole('button', {name: 'Next'}).click();
  await expect(page).toHaveURL(/offset=50&version=sha256%3A[0-9a-f]{64}/);
  await expect(page.getByText(/^51–\d+ of \d+ results$/)).toBeVisible();
  await control(request, '/__test/rotate');
  await page.reload();
  await expect(page.getByText('The trade dataset changed. Showing the first page of the new snapshot.')).toBeVisible();
  await expect(page).not.toHaveURL(/offset=/);
  await expect(page.getByText(/^1–50 of \d+ results$/)).toBeVisible();
});

test('service unavailable shows retry; empty search and unknown member are explicit', async ({page, request}) => {
  await control(request, '/__test/trades/down');
  await page.goto('/members');
  const listAlert = page.getByRole('alert').filter({hasText: 'Trade data is temporarily unavailable.'});
  await expect(listAlert).toBeVisible();
  await expect(page.getByRole('alert').filter({hasText: 'Activity charts are unavailable'})).toBeVisible();
  await control(request, '/__test/trades/up');
  await listAlert.getByRole('button', {name: 'Try again'}).click();
  await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
  await page.getByLabel('Member name').fill('zzzz');
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await expect(page.getByText('No members match ‘zzzz’')).toBeVisible();
  await page.goto('/members/m_' + '0'.repeat(64));
  await expect(page.getByRole('alert')).toHaveText('This member is not available in the loaded snapshot');
});

test('hostile URL query and row text stay inert', async ({page}) => {
  let dialogs = 0; page.on('dialog', d => { dialogs++; d.dismiss(); });
  await page.goto('/members?query=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
  await expect(page.getByRole('link', {name: 'Synthetic <img src=x onerror=alert(1)> Hostile'})).toBeVisible();
  expect(await page.locator('main img').count()).toBe(0);
  await page.goto('/members?offset=-1&bogus=1');
  await expect(page.getByText('Invalid URL parameters. Showing the first page.')).toBeVisible();
  await page.goto('/members?query=Hostile');
  await page.locator('ul.member-rows .mr-name a').first().click();
  await expect(page.getByRole('heading', {level: 1})).toHaveText('Synthetic <img src=x onerror=alert(1)> Hostile');
  await expect(page.getByText('<script>alert(1)</script> NVDA')).toBeVisible();
  await expect(page.getByRole('link', {name: /View filing for/})).toHaveCount(0);
  expect(await page.locator('table img, table script').count()).toBe(0);
  for (const href of await page.locator('a[href]').evaluateAll(as => as.map(a => a.getAttribute('href'))))
    expect(href).not.toMatch(/^\s*javascript:/i);
  expect(dialogs).toBe(0);
});

test.describe('375px mobile', () => {
  test.use({viewport: {width: 375, height: 812}, isMobile: true, hasTouch: true});
  test('member detail fits without page scroll; uncertainty and filings reachable; keyboard focus', async ({page}) => {
    await page.goto('/members?query=Synthetic%20Alex');
    // This disclosure group (no district) has an uncertain ticker match.
    await page.locator('ul.member-rows li', {hasText: 'District not reported'}).locator('.mr-name a').click();
    await expect(page.getByText(/recorded trades? found/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole('region', {name: 'Recorded trades'})).toBeVisible();
    await expect(page.getByRole('link', {name: /View filing for/}).first()).toBeAttached();
    await page.getByRole('region', {name: 'Recorded trades'}).evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await page.getByText('Ticker match uncertain').first().click();
    await expect(page.getByText('The extracted asset may not match').first()).toBeVisible();
    await page.getByLabel('Ticker').focus();
    await expect(page.getByLabel('Ticker')).toBeFocused();
    for (const path of ['/members', '/companies/NVDA']) {
      await page.goto(path);
      await expect(page.getByRole('heading', {level: 1})).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
    }
  });
});
