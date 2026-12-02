// Story (e): when a backend is down the user sees a clear message and Try again, never a blank page.
import {test, expect, given, when, then, and, ask, complete, notBlank, resetAfterEach} from './support.mjs';
resetAfterEach();

test('Given the trade service is down, when a user opens the directory and a member, then each view explains the outage with Try again, and recovers once the service is back', async ({page, request}) => {
  await given('the trade service is down', async () => { await request.post('/__test/trades/down'); });
  await when('the user opens House Members', async () => { await page.goto('/members'); });
  await then('the page explains the outage and offers Try again, with the page still rendered', async () => {
    const alert = page.getByRole('alert').filter({hasText: 'Trade data is temporarily unavailable.'});
    await expect(alert).toBeVisible();
    await expect(alert.getByRole('button', {name: 'Try again'})).toBeVisible();
    await notBlank(page);
  });
  await and('Try again recovers once the service is back', async () => {
    await request.post('/__test/trades/up');
    await page.getByRole('alert').filter({hasText: 'Trade data is temporarily unavailable.'}).getByRole('button', {name: 'Try again'}).click();
    await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
  });
});

test('Given the report database is down, when a user opens a company, then the report area explains it with Try again while Ask and trades still work', async ({page, request}) => {
  await given('the report database is down', async () => { await request.post('/__test/reports/down'); });
  await when('the user opens the NVDA company page', async () => { await page.goto('/companies/NVDA'); });
  await then('the report shows a clear error with Try again; trades and Ask are still there', async () => {
    const alert = page.getByRole('alert').filter({hasText: 'Could not load the company report.'});
    await expect(alert).toBeVisible();
    await expect(page.getByText(/recorded trades found/)).toBeVisible();
    await expect(page.getByRole('button', {name: 'Ask', exact: true})).toBeVisible();
    await notBlank(page);
    await request.post('/__test/reports/up');
    await alert.getByRole('button', {name: 'Try again'}).click();
    await expect(page.locator('.metrics article').first()).toBeVisible();
  });
});

test('Given the answer model is down, when a user asks a question, then the sources still show with a clear failure and Retry that works once the model is back', async ({page, request}) => {
  await given('the answer model is down', async () => { await request.post('/__test/llm/down'); });
  await when('the user asks about NVIDIA revenue', async () => {
    await page.goto('/companies/NVDA');
    await ask(page, 'How did NVIDIA revenue change?');
  });
  await then('the failure is explained and the retrieved sources are still shown', async () => {
    await expect(page.getByText(/^Answer failed: The answer model is unavailable\./)).toBeVisible({timeout: 15000});
    await expect(page.getByRole('heading', {name: 'Source passages'})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Retry'})).toBeVisible();
    await notBlank(page);
  });
  await and('Retry answers once the model is back', async () => {
    await request.post('/__test/llm/up');
    await page.getByRole('button', {name: 'Retry'}).click();
    await complete(page);
  });
});

test('Given the network drops, when a user opens the directory, then they see a clear message with Try again instead of a blank page', async ({page}) => {
  await given('requests to the members API fail at the network level', async () => {
    await page.route('**/api/members?*', route => route.abort('internetdisconnected'));
  });
  await when('the user opens House Members', async () => { await page.goto('/members'); });
  await then('the directory explains the failure with Try again', async () => {
    const alert = page.getByRole('alert').filter({hasText: 'Trade data is temporarily unavailable.'});
    await expect(alert.getByRole('button', {name: 'Try again'})).toBeVisible();
    await notBlank(page);
    await page.unroute('**/api/members?*');
    await alert.getByRole('button', {name: 'Try again'}).click();
    await expect(page.getByText(/^\d+ members found$/)).toBeVisible();
  });
});
