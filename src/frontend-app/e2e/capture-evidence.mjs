// Captures fixture-backed evidence into docs/evidence/frontend-react/. Every capture shows the
// "Demo data · fixture-backed" marker. Usage: npm run build && node e2e/capture-evidence.mjs
import {chromium} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require = createRequire(import.meta.url);
const {start} = require('./fixture-server.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../../docs/evidence/frontend-react');
fs.mkdirSync(out, {recursive: true});
const harness = await start({port: Number(process.env.E2E_PORT || 4174)});
const B = harness.url;
const browser = await chromium.launch();
const shots = [];
async function shot(page, name, note, {full = true} = {}) {
  await page.waitForTimeout(150);
  await page.screenshot({path: path.join(out, name), fullPage: full});
  shots.push({file: name, viewport: page.viewportSize(), url: page.url().replace(B, ''), note});
}
const ask = async (page, q) => { await page.getByLabel('Question').fill(q); await page.getByRole('button', {name: 'Ask', exact: true}).click(); };
const alexZZ01 = async page => {
  await page.goto(B + '/members?query=Alex');
  await page.locator('ul.member-rows li', {hasText: 'ZZ-01'}).locator('.mr-name a').click();
  await page.getByText(/recorded trades? found/).waitFor();
};
try {
  // Desktop
  const desktop = await browser.newContext({viewport: {width: 1440, height: 900}});
  let page = await desktop.newPage();
  await page.goto(B + '/');
  await page.getByText(/^\d+ members found$/).waitFor();
  await shot(page, 'desktop-members-directory.png', 'Root redirects to House Members; directory of synthetic disclosure groups, page 1 of 2.', {full: false});
  await alexZZ01(page);
  await shot(page, 'desktop-member-detail.png', 'Member detail: recorded trades incl. an exact duplicate disclosure kept as two rows, partial sale, unknown owner.');
  await page.goto(B + '/companies/NVDA');
  await page.getByText('$215.9B').first().waitFor();
  await shot(page, 'desktop-company-report.png', 'NVDA company report (historical report fixture, data_version 139f9cc7e3db) with matched trades and Ask.');
  await ask(page, 'Slowly: how did NVIDIA revenue change?');
  await page.getByRole('heading', {name: 'Source passages'}).waitFor();
  await page.getByRole('region', {name: 'Answer'}).scrollIntoViewIfNeeded();
  await shot(page, 'desktop-ask-sources-before-answer.png', 'Sources and computed facts are visible before any generated text arrives.', {full: false});
  await page.getByTestId('answer-text').waitFor();
  await page.waitForTimeout(1800);
  await page.getByRole('heading', {name: 'Generated answer'}).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 250);
  await shot(page, 'desktop-ask-streaming.png', 'Answer streaming token by token; Stop available.', {full: false});
  await page.getByText('Answer complete.').waitFor({timeout: 30000});
  await shot(page, 'desktop-ask-complete.png', 'Completed answer with [F]/[1] citations linked to computed facts and source passage.', {full: false});
  await ask(page, 'Please stop me: how did NVIDIA revenue change?');
  await page.getByTestId('answer-text').waitFor();
  await page.waitForTimeout(1500);
  await page.getByRole('button', {name: 'Stop'}).click();
  await page.getByRole('heading', {name: 'Generated answer'}).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 250);
  await shot(page, 'desktop-ask-stopped.png', 'Stop keeps partial text and sources: "Stopped. This answer is incomplete." Retry offered.', {full: false});
  await ask(page, 'drop slowly: how did NVIDIA revenue change?');
  await page.getByText('Connection interrupted. Partial answer shown.').waitFor({timeout: 15000});
  await page.getByRole('heading', {name: 'Generated answer'}).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 250);
  await shot(page, 'desktop-ask-interrupted.png', 'Server socket severed mid-answer: interruption message, partial text, Retry.', {full: false});
  await alexZZ01(page);
  await page.getByText('Ask about company filings').click();
  await ask(page, 'nothing matches zzz');
  await page.getByText('No matching sources were found for this question.').waitFor();
  await page.locator('details.ask-disclosure').scrollIntoViewIfNeeded();
  await shot(page, 'desktop-member-ask-no-sources.png', 'Member-page Ask: scope disclaimer; no-sources terminal state without generation.', {full: false});
  await page.goto(B + '/members/m_' + '0'.repeat(64));
  await page.getByRole('alert').first().waitFor();
  await shot(page, 'desktop-member-not-found.png', 'Valid-format unknown member ID: explicit not-available state.', {full: false});
  await fetch(B + '/__test/trades/down', {method: 'POST'});
  await page.goto(B + '/members');
  await page.getByRole('alert').first().waitFor();
  await shot(page, 'desktop-trades-unavailable.png', 'Trade service unavailable (503): error with Try again, no false empty state.', {full: false});
  await fetch(B + '/__test/trades/up', {method: 'POST'});
  await page.goto(B + '/members');
  await page.getByRole('button', {name: 'Next'}).click();
  await page.getByText(/^51–/).waitFor();
  await fetch(B + '/__test/rotate', {method: 'POST'});
  await page.reload();
  await page.getByText('The trade dataset changed.', {exact: false}).waitFor();
  await shot(page, 'desktop-snapshot-changed.png', 'Snapshot replaced while on page 2: 409 -> reset to page 1 with announcement.', {full: false});
  await page.goto(B + '/companies/TSLA?tab=trades');
  await page.locator('table.trades tbody tr').first().waitFor();
  await shot(page, 'desktop-company-trades-only.png', 'Ticker outside report coverage: trades kept, report-unavailable copy, Ask hidden with reason.', {full: false});
  await desktop.close();

  // Mobile 375px
  const mobile = await browser.newContext({viewport: {width: 375, height: 812}, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
  page = await mobile.newPage();
  await alexZZ01(page);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await shot(page, 'mobile-375-member-detail.png', `375px member detail; no horizontal page scroll (scrollWidth<=innerWidth: ${fits}); table scrolls in its own region.`);
  await page.goto(B + '/members');
  await page.getByText(/^\d+ members found$/).waitFor();
  await shot(page, 'mobile-375-members-directory.png', '375px directory.', {full: false});
  await page.goto(B + '/companies/NVDA');
  await page.getByText('$215.9B').first().waitFor();
  await shot(page, 'mobile-375-company-report.png', '375px company report.', {full: false});
  await mobile.close();

  // Stream walkthrough video
  const videoDir = path.join(out, '.video-tmp');
  const rec = await browser.newContext({viewport: {width: 1280, height: 800}, recordVideo: {dir: videoDir, size: {width: 1280, height: 800}}});
  page = await rec.newPage();
  await page.goto(B + '/companies/NVDA');
  await page.getByText('$215.9B').first().waitFor();
  await page.getByRole('heading', {name: 'Ask about NVDA filings'}).scrollIntoViewIfNeeded();
  await ask(page, 'Slowly: how did NVIDIA revenue change?');
  await page.getByText('Answer complete.').waitFor({timeout: 30000});
  await page.waitForTimeout(800);
  await ask(page, 'Please stop me: how did NVIDIA revenue change?');
  await page.getByTestId('answer-text').waitFor();
  await page.waitForTimeout(1500);
  await page.getByRole('button', {name: 'Stop'}).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', {name: 'Retry'}).click();
  await page.getByText('Answer complete.').waitFor({timeout: 30000});
  await page.waitForTimeout(1000);
  const video = page.video();
  await rec.close();
  fs.renameSync(await video.path(), path.join(out, 'stream-walkthrough.webm'));
  fs.rmSync(videoDir, {recursive: true, force: true});

  // Timed SSE trace over real HTTP (no browser): event arrival offsets in ms.
  const t0 = performance.now();
  const response = await fetch(B + '/api/ask/stream', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({query: 'How did NVIDIA revenue change?', ticker: 'NVDA'})});
  const events = [];
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, {stream: true});
    let i;
    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      if (!event) continue;
      const data = JSON.parse(/^data: (.*)$/m.exec(frame)[1]);
      events.push({ms: Math.round(performance.now() - t0), event,
        ...(event === 'delta' ? {text: data.text} : event === 'status' ? {stage: data.stage} : event === 'done' ? {cached: data.cached, answer_chars: data.answer.length} : event === 'context' ? {sources: data.results.length, data_version: data.data_version} : {})});
    }
  }
  const trace = {label: 'FIXTURE-BACKED: real createApp + chat handlers over HTTP; fake Ollama NDJSON upstream (90 ms/token). Not a live model.',
    http: {status: response.status, content_type: response.headers.get('content-type'), cache_control: response.headers.get('cache-control')},
    first_context_ms: events.find(e => e.event === 'context')?.ms, first_delta_ms: events.find(e => e.event === 'delta')?.ms,
    done_ms: events.find(e => e.event === 'done')?.ms, delta_count: events.filter(e => e.event === 'delta').length, events};
  fs.writeFileSync(path.join(out, 'stream-trace.json'), JSON.stringify(trace, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'captures.json'), JSON.stringify({label: 'FIXTURE-BACKED demo data (synthetic members, historical NVDA report fixture).', shots}, null, 2) + '\n');
  console.log(JSON.stringify({shots: shots.length, trace: {first_context_ms: trace.first_context_ms, first_delta_ms: trace.first_delta_ms, done_ms: trace.done_ms, deltas: trace.delta_count}}));
} finally {
  await browser.close();
  await harness.close();
}
