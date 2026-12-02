// Story (c): a user asks who sold MSFT and gets computed facts first, then a streamed answer whose every [n]
// citation opens a real passage.
import {test, expect, given, when, then, and, ask, answerText, complete, money, resetAfterEach} from './support.mjs';
resetAfterEach();

test('Given the MSFT company page, when a user asks who sold MSFT, then computed trade facts appear first, then a streamed answer whose every citation opens a real passage', async ({page, request}) => {
  test.slow(); // the slow fake model (450 ms per word) keeps the sources-first window observable
  // Independent recount from the trade records the page is built on.
  const {trades} = await (await request.get('/api/trades/MSFT?limit=500')).json();
  const sells = trades.filter(t => ['S', 'S (partial)'].includes(t.txn_type));
  const brackets = sells.map(t => t.amount_range).filter(Boolean).map(a => a.match(/[\d,]+/g).map(n => Number(n.replace(/,/g, ''))));
  const low = brackets.reduce((s, [a]) => s + a, 0), high = brackets.reduce((s, [, b]) => s + b, 0);

  await given('the MSFT company page', async () => {
    await page.goto('/companies/MSFT');
    await expect(page.getByRole('heading', {name: 'Ask about MSFT filings'})).toBeVisible();
  });
  await when('the user asks "Slowly, who sold MSFT?"', async () => {
    await ask(page, 'Slowly, who sold MSFT?');
  });
  await then('the computed trade statistics are shown before any generated text, with numbers that match the records', async () => {
    const stats = page.getByTestId('trade-summary');
    await expect(stats).toBeVisible();
    await expect(answerText(page)).toHaveCount(0);
    await expect(stats).toContainText(`House members reported ${sells.length} sales of MSFT`);
    await expect(stats).toContainText(`totaling ${money(low)} to ${money(high)}`);
    const missing = sells.length - brackets.length;
    if (missing) await expect(stats).toContainText(`${missing} sale${missing === 1 ? '' : 's'} without an amount`);
  });
  await and('the answer streams in and completes', async () => {
    await expect(page.getByText('Sources ready. Generating answer…')).toBeVisible();
    await expect(answerText(page)).not.toBeEmpty();
    await complete(page);
    const stats = await page.getByTestId('trade-summary').boundingBox(), text = await answerText(page).boundingBox();
    expect(stats.y).toBeLessThan(text.y);
  });
  await and('every [n] in the answer opens a passage that exists; citations to missing passages were removed', async () => {
    const answer = await answerText(page).textContent();
    expect(answer).not.toMatch(/\[(0|[4-9]|\d{2,})\]/);
    expect(answer).not.toContain('Related filings appear in');
    const cites = page.locator('[data-testid="answer-text"] a.cite');
    const labels = await cites.allTextContents();
    expect(labels.length).toBeGreaterThanOrEqual(2);
    // Every bracket in the text is a link (no dead plain-text citations left).
    expect(labels.length).toBe((answer.match(/\[(?:F|\d+)\]/g) || []).length);
    const passages = page.locator('ol.sources > li');
    for (let i = 0; i < labels.length; i++) {
      const cite = cites.nth(i);
      const target = (await cite.getAttribute('href')).slice(1);
      await cite.click();
      const region = page.locator(`[id="${target}"]`);
      await expect(region.locator('details')).toHaveAttribute('open', '');
      if (labels[i] === '[F]') await expect(region).toContainText('House trades in MSFT');
      else {
        const n = Number(labels[i].slice(1, -1));
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(await passages.count());
        await expect(region.locator('blockquote')).not.toBeEmpty();
        await expect(region.locator('summary')).toHaveText(new RegExp(`^\\[${n}\\] `));
      }
    }
  });
});
