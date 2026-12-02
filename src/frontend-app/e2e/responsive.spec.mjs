// Responsive layout at phone (375 px) and tablet (768 px) widths: no horizontal page scroll on any view, and the
// primary actions are visible and fully inside the viewport once scrolled to. Segmented radio buttons are checked
// through their visible label (the native input is visually hidden).
import {test, expect} from '@playwright/test';

const noHorizontalScroll = async (page, label) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label} overflows horizontally`).toBeLessThanOrEqual(0);

async function fullyInView(page, locator, label) {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  const width = page.viewportSize().width;
  expect(box.x, `${label} starts off-screen`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label} is cut off on the right`).toBeLessThanOrEqual(width + 0.5);
  expect(box.height, `${label} is collapsed`).toBeGreaterThanOrEqual(16);
}

for (const width of [375, 768]) {
  test.describe(`${width}px`, () => {
    test.use({viewport: {width, height: 900}, isMobile: width < 500, hasTouch: width < 500});

    test('members directory: no horizontal scroll; search, sort and paging reachable', async ({page}) => {
      await page.goto('/members');
      await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
      await noHorizontalScroll(page, '/members');
      await fullyInView(page, page.getByRole('navigation', {name: 'Primary'}), 'primary nav');
      await fullyInView(page, page.getByLabel('Member name'), 'search box');
      await fullyInView(page, page.getByRole('button', {name: 'Search', exact: true}), 'Search');
      await fullyInView(page, page.locator('label', {has: page.getByRole('radio', {name: 'Most trades'})}), 'sort');
      await fullyInView(page, page.getByRole('button', {name: 'Next'}), 'Next page');
    });

    test('member detail: no horizontal scroll; filters and filing links reachable', async ({page}) => {
      await page.goto('/members?query=Synthetic%20Alex%20Example');
      await page.locator('ul.member-rows li', {hasText: 'ZZ-01'}).locator('.mr-name a').click();
      await expect(page.getByText(/recorded trades? found/)).toBeVisible();
      await noHorizontalScroll(page, 'member detail');
      await fullyInView(page, page.getByRole('link', {name: 'Back to House Members'}), 'Back');
      await fullyInView(page, page.getByLabel('Ticker'), 'ticker filter');
      await fullyInView(page, page.getByRole('button', {name: 'Apply filters'}), 'Apply filters');
      await fullyInView(page, page.getByRole('region', {name: 'Recorded trades'}), 'trades table region');
    });

    test('company page: no horizontal scroll on any tab; section tabs, Ask and trade filters reachable', async ({page}) => {
      for (const tab of ['overview', 'financials', 'trades']) {
        await page.goto(`/companies/NVDA?tab=${tab}`);
        await expect(page.getByText(/recorded trades found/)).toBeVisible();
        await noHorizontalScroll(page, `NVDA ${tab}`);
      }
      await fullyInView(page, page.getByRole('navigation', {name: 'Company sections'}), 'section tabs');
      await fullyInView(page, page.getByLabel('Question'), 'question box');
      await fullyInView(page, page.getByRole('button', {name: 'Ask', exact: true}), 'Ask');
      await fullyInView(page, page.locator('label', {has: page.getByRole('radio', {name: 'Sells'})}), 'kind filter');
    });

    test('Ask: no horizontal scroll while streaming or with a long cited answer; Stop and Retry reachable', async ({page}) => {
      await page.goto('/companies/MSFT');
      await page.getByLabel('Question').fill('Please stop: who sold MSFT and why? '.repeat(6).trim());
      await page.getByRole('button', {name: 'Ask', exact: true}).click();
      await expect(page.getByTestId('trade-summary')).toBeVisible();
      await fullyInView(page, page.getByRole('button', {name: 'Stop'}), 'Stop');
      await noHorizontalScroll(page, 'streaming');
      await page.getByRole('button', {name: 'Stop'}).click();
      await fullyInView(page, page.getByRole('button', {name: 'Retry'}), 'Retry');
      for (const summary of await page.locator('.answer details > summary').all()) await summary.click();
      await noHorizontalScroll(page, 'answer with sources expanded');
      await fullyInView(page, page.getByTestId('trade-summary'), 'trade statistics');
    });
  });
}
