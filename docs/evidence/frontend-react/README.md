# React frontend evidence (November 29, 2026)

**Everything in this folder is fixture-backed demo data, not live production.** Each screenshot shows the
`Demo data · fixture-backed` badge (pinned bottom-left, so it stays in scrolled frames), which only appears when the server is built with
`publicConfig.demo_data: true` (the test harness). Production always serves `demo_data: false`.

## What produced it

- **Server:** the real `createApp`, `createMemberProxy` and chat handlers from `src/frontend-app/server/`,
  serving the real `npm run build` output (`dist/`). Harness: `src/frontend-app/e2e/fixture-server.cjs`.
- **Upstreams:** local fakes reached over real HTTP.
  - **Trade API:** synthetic members and trades. Every name starts with "Synthetic"; ZZ-* districts and
    example.invalid filing links are fictional. One row deliberately contains markup and a `javascript:` URL
    to show it renders as inert text.
  - **Model:** a fake Ollama `/api/chat` that streams NDJSON tokens (90 ms each, 450 ms for "slow"/"stop"
    questions). Answers are canned text, not model output.
- **NVDA report:** the historical report fixture `tests/fixtures/report.json` (data_version `139f9cc7e3db`,
  copied from `docs/evidence/report_NVDA.json`). Other tickers have no fixture report.
- **Browser:** Chromium (Playwright 1.65.1), Node 22.22.0, captured from the commit that last changed
  this folder (`git log -1 -- docs/evidence/frontend-react`).

## Reproduce

```bash
cd src/frontend-app
npm ci && npx playwright install chromium
npm run build
node e2e/capture-evidence.mjs   # rewrites this folder
npm run test:e2e                # the 14 asserted browser flows
```

## Files

| File | Viewport | Shows |
| --- | --- | --- |
| `desktop-members-directory.png` | 1440×900 | `/` lands on House Members; page 1 of 2 of disclosure groups |
| `desktop-member-detail.png` | 1440×900, full page | Member detail: exact duplicate disclosures kept as 2 rows, partial sale, unknown owner |
| `desktop-company-report.png` | 1440×900, full page | NVDA report (historical fixture), matched trades, Ask |
| `desktop-ask-sources-before-answer.png` | 1440×900 | Computed facts and source passage shown before any generated text |
| `desktop-ask-streaming.png` | 1440×900 | Partial answer mid-stream with Stop |
| `desktop-ask-complete.png` | 1440×900 | Completed answer; `[F]`/`[1]` link to facts and passage |
| `desktop-ask-stopped.png` | 1440×900 | Stop: partial text kept, "Stopped. This answer is incomplete.", Retry |
| `desktop-ask-interrupted.png` | 1440×900 | Server socket cut mid-answer: "Connection interrupted. Partial answer shown." |
| `desktop-member-ask-no-sources.png` | 1440×900 | Member-page Ask scope disclaimer; no-sources terminal state |
| `desktop-member-not-found.png` | 1440×900 | Valid-format unknown member ID |
| `desktop-trades-unavailable.png` | 1440×900 | Trade API 503: error with Try again, not a false empty list |
| `desktop-snapshot-changed.png` | 1440×900 | Snapshot replaced while on page 2: 409 resets to page 1 with notice |
| `desktop-company-trades-only.png` | 1440×900 | TSLA: trades kept, report unavailable, Ask hidden with reason |
| `mobile-375-*.png` | 375×812 @2x | Member detail (full page), directory, company report; no horizontal page scroll |
| `stream-walkthrough.webm` | 1280×800 | Video: ask → sources → streamed answer → complete; ask → Stop → Retry → complete |
| `stream-trace.json` | n/a | Timed SSE events over HTTP: context at ~2 ms, first token ~95 ms, done ~3 s, 32 deltas |
| `captures.json` | n/a | Machine-readable list of the screenshots with URL and note |

## What this does and does not verify

- **Verified here:** routing, deep links, loading/error/empty states, snapshot conflict handling, inert hostile
  text, 375px layout, SSE framing and event order through the real handlers, Stop/Retry/interruption UI, and
  that Stop and navigation abort the upstream model request (the fake model counts closed requests).
- **Not verified here:** Cloud Run delivery of incremental SSE, real Gemma latency, the production prediction
  snapshot, and the production database. Those are release checks in
  `docs/superpowers/plans/2026-11-29-capitolgains-rollout.md` and need an authenticated cloud session.
