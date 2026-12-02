// Story (d): a user can stop and retry an answer.
import {test, expect, given, when, then, and, ask, answerText, complete, resetAfterEach} from './support.mjs';
resetAfterEach();

test('Given an answer is streaming, when the user presses Stop and then Retry, then the partial answer is kept and marked incomplete, and Retry replaces it with one complete answer', async ({page, request}) => {
  const before = await (await request.get('/__test/state')).json();
  let partial;
  await given('an answer is streaming on the NVDA page', async () => {
    await page.goto('/companies/NVDA');
    await ask(page, 'Please stop: how did NVIDIA revenue change?');
    await expect(answerText(page)).toContainText('NVIDIA');
  });
  await when('the user presses Stop', async () => {
    await page.getByRole('button', {name: 'Stop'}).click();
  });
  await then('the partial text stays, is marked incomplete, and the model call is cancelled', async () => {
    await expect(page.getByText('Stopped. This answer is incomplete.')).toBeVisible();
    partial = await answerText(page).textContent();
    await page.waitForTimeout(1200);
    expect(await answerText(page).textContent()).toBe(partial);
    await expect.poll(async () => (await (await request.get('/__test/state')).json()).llmAborted).toBeGreaterThan(before.llmAborted);
    await expect(page.getByRole('button', {name: 'Stop'})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Ask', exact: true})).toBeEnabled();
  });
  await when('the user presses Retry', async () => {
    await page.getByRole('button', {name: 'Retry'}).click();
  });
  await and('the same question is answered in full, once, replacing the partial text', async () => {
    await complete(page);
    const final = await answerText(page).textContent();
    expect(final.length).toBeGreaterThan(partial.length);
    expect(final.match(/NVIDIA revenue grew/g)).toHaveLength(1);
    await expect(page.locator('.question strong')).toHaveText('Please stop: how did NVIDIA revenue change?');
  });
});
