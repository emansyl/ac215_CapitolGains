// Shared steps for the acceptance stories. Each story file is one user story; its test title reads Given/When/Then
// and each clause is a test.step, so the report shows which part of the story failed.
import {test, expect} from '@playwright/test';
export {test, expect};

// Restore every fixture outage after each story, whatever happened.
export function resetAfterEach() {
  test.afterEach(async ({request}) => { await request.post('/__test/reset'); });
}
export const given = (text, body) => test.step(`Given ${text}`, body);
export const when = (text, body) => test.step(`When ${text}`, body);
export const then = (text, body) => test.step(`Then ${text}`, body);
export const and = (text, body) => test.step(`And ${text}`, body);

export async function ask(page, question) {
  await page.getByLabel('Question').fill(question);
  await page.getByRole('button', {name: 'Ask', exact: true}).click();
}
export const answerText = page => page.getByTestId('answer-text');
export const complete = page => expect(page.getByText('Answer complete.')).toBeVisible({timeout: 30000});

// The page is never blank: one h1 and some main content are always rendered.
export async function notBlank(page) {
  await expect(page.getByRole('heading', {level: 1})).toHaveCount(1);
  expect((await page.locator('main').innerText()).trim().length).toBeGreaterThan(40);
}

// Same rule as the server's money() in reports.cjs, so expected totals are computed independently of the page.
export function money(n) {
  if (n >= 1e9) return `$${+(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n}`;
}
