// Story (a): a voter looks up a member and sees every trade with a filing link.
import {test, expect, given, when, then, and, resetAfterEach} from './support.mjs';
resetAfterEach();

test('Given the House Members directory, when a voter searches for a member and opens them, then every recorded trade is listed with a link to its filing', async ({page, request}) => {
  // The disclosure group the voter is looking for, as the API reports it.
  const directory = await (await request.get('/api/members?query=Synthetic%20Alex%20Example&limit=100')).json();
  const target = directory.members.find(m => m.state_district === 'ZZ-01');
  const api = await (await request.get(`/api/members/${target.id}/trades?limit=500`)).json();
  expect(api.total).toBeGreaterThan(0);

  await given('the House Members directory', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', {level: 1, name: 'House Members'})).toBeVisible();
    await expect(page).toHaveTitle('House Members · CapitolGains');
  });
  await when('the voter searches for "Synthetic Alex Example" and opens the ZZ-01 member', async () => {
    await page.getByLabel('Member name').fill('Synthetic Alex Example');
    await page.getByRole('button', {name: 'Search', exact: true}).click();
    await page.locator('ul.member-rows li', {hasText: 'ZZ-01'}).getByRole('link', {name: target.name}).click();
  });
  await then('the member page names the member and shows the trade count the records hold', async () => {
    await expect(page.getByRole('heading', {level: 1, name: target.name})).toBeFocused();
    await expect(page).toHaveTitle(`${target.name}: recorded trades · CapitolGains`);
    await expect(page.getByText(`${api.total} recorded ${api.total === 1 ? 'trade' : 'trades'} found`)).toBeVisible();
  });
  await and('every trade is a row, each with a working filing link to the original disclosure', async () => {
    const rows = page.locator('table.trades tbody tr');
    await expect(rows).toHaveCount(api.total);
    const links = await rows.getByRole('link', {name: /View filing for/}).evaluateAll(as => as.map(a => ({href: a.href, target: a.target, rel: a.rel})));
    expect(links.map(l => l.href)).toEqual(api.trades.map(t => t.filing_url));
    for (const link of links) {
      expect(link.href).toMatch(/^https:\/\//);
      expect(link.target).toBe('_blank');
      expect(link.rel).toContain('noopener');
    }
  });
});
