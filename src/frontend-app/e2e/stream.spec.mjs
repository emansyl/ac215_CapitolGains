import {test, expect} from '@playwright/test';
// Answers stream from the real chat handlers through a fake Ollama NDJSON server over HTTP.
// Question keywords steer the fake: "stop"/"slow" = 450 ms per token, "drop" = browser socket cut,
// "cut" = model connection dies mid-answer, "flaky" = first attempt fails, "nothing" = no sources.
const state = async request => (await request.get('/__test/state')).json();
const answerText = page => page.getByTestId('answer-text');
async function ask(page, question) {
  await page.getByLabel('Question').fill(question);
  await page.getByRole('button', {name: 'Ask', exact: true}).click();
}

test('sources arrive before any answer text, then an authoritative complete answer', async ({page}) => {
  await page.goto('/companies/NVDA');
  await ask(page, 'Slowly: how did NVIDIA revenue change?');
  await expect(page.getByRole('heading', {name: 'Source passages'})).toBeVisible();
  await expect(page.locator('summary', {hasText: 'Computed facts'})).toBeVisible();
  await expect(page.getByText('Sources: NVDA · Source snapshot 139f9cc7e3db')).toBeVisible();
  await expect(answerText(page)).toHaveCount(0);
  await expect(page.getByText('Sources ready. Generating answer…')).toBeVisible();
  await expect(answerText(page)).toContainText('NVIDIA');
  const partial = await answerText(page).textContent();
  await expect(page.getByText('Answer complete.')).toBeVisible({timeout: 30000});
  const final = await answerText(page).textContent();
  expect(final.length).toBeGreaterThan(partial.length);
  await expect(page.getByRole('link', {name: '[1] Source 1'})).toBeVisible();
  await expect(page.getByRole('link', {name: '[F] Computed facts'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Stop'})).toHaveCount(0);
});

test('Stop keeps partial text, cancels upstream; Retry replaces rather than appends', async ({page, request}) => {
  const before = await state(request);
  await page.goto('/companies/NVDA');
  await ask(page, 'Please stop me: how did NVIDIA revenue change?');
  await expect(answerText(page)).toContainText('revenue');
  await page.getByRole('button', {name: 'Stop'}).click();
  await expect(page.getByText('Stopped. This answer is incomplete.')).toBeVisible();
  const stopped = await answerText(page).textContent();
  await page.waitForTimeout(1500);
  expect(await answerText(page).textContent()).toBe(stopped);
  await expect.poll(async () => (await state(request)).llmAborted).toBeGreaterThan(before.llmAborted);
  await page.getByRole('button', {name: 'Retry'}).click();
  await expect(page.getByText('Answer complete.')).toBeVisible({timeout: 30000});
  const final = await answerText(page).textContent();
  expect(final.match(/NVIDIA revenue grew/g)).toHaveLength(1);
});

test('abrupt connection loss shows interruption with partial text and Retry', async ({page}) => {
  await page.goto('/companies/NVDA');
  await ask(page, 'drop slowly: how did NVIDIA revenue change?');
  await expect(page.getByText('Connection interrupted. Partial answer shown.')).toBeVisible({timeout: 15000});
  await expect(answerText(page)).not.toBeEmpty();
  await expect(page.getByRole('button', {name: 'Retry'})).toBeVisible();
});

test('model failure mid-answer and failed first attempt are retryable errors', async ({page}) => {
  await page.goto('/companies/NVDA');
  await ask(page, 'cut: how did NVIDIA revenue change?');
  await expect(page.getByText(/^Answer failed: .* Partial answer shown\.$/)).toBeVisible({timeout: 15000});
  await ask(page, 'flaky: how did NVIDIA revenue change?');
  await expect(page.getByText(/^Answer failed: /)).toBeVisible({timeout: 15000});
  await page.getByRole('button', {name: 'Retry'}).click();
  await expect(page.getByText('Answer complete.')).toBeVisible({timeout: 30000});
});

test('no sources ends with an explicit message and no generation', async ({page, request}) => {
  const before = await state(request);
  await page.goto('/members?query=Synthetic%20Alex');
  await page.locator('ul.member-rows .mr-name a').first().click();
  await page.getByText('Ask about company filings').click();
  await expect(page.getByText('They are not filtered to this member or these trade filters.')).toBeVisible();
  await ask(page, 'nothing matches zzz');
  await expect(page.getByText('No matching sources were found for this question.')).toBeVisible();
  expect((await state(request)).llmRequests).toBe(before.llmRequests);
});

test('navigating away aborts the stream and late text never reaches the next page', async ({page, request}) => {
  const before = await state(request);
  await page.goto('/companies/NVDA');
  await ask(page, 'Slowly: how did NVIDIA revenue change?');
  await expect(answerText(page)).toContainText('NVIDIA');
  await page.getByRole('link', {name: 'House Members'}).click();
  await expect(page.getByRole('heading', {level: 1, name: 'House Members'})).toBeVisible();
  await expect.poll(async () => (await state(request)).llmAborted).toBeGreaterThan(before.llmAborted);
  await page.waitForTimeout(1500);
  await expect(page.getByRole('region', {name: 'Answer'})).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('heading', {name: 'Ask about NVDA filings'})).toBeVisible();
  await expect(page.getByRole('region', {name: 'Answer'})).toHaveCount(0);
});
