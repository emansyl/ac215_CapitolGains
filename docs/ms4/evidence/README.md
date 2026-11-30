# MS4 evidence: the frontend talking to the API end to end

Captured on 2026-11-30 from the **live Cloud Run deployment** (https://frontend-app-64dmk7w5la-uc.a.run.app) with headless Chromium at 1440×900. Real data: the production prediction snapshot from the trade-matcher and the MS2 report tables. `live-captures.json` records the URL and timestamp of each capture.

| File | What it shows |
| --- | --- |
| `live-members-directory.png` | Root redirects to `/members`: 141 House members found in the loaded disclosures (from `GET /api/members` → trade-matcher `/members`) |
| `live-member-detail.png` | One member's recorded trades: filters, amount ranges, uncertainty and scanned-form markers, filing links (`GET /api/members/:id/trades`) |
| `live-company-report.png` | `/companies/MSFT`: KPIs and flags computed from SEC XBRL (`GET /api/report/MSFT`), trades the model matched to MSFT (`GET /api/trades/MSFT`), the Ask panel |
| `live-ask-sources.png` | After asking "Who in Congress sold Microsoft stock?": the computed trade statistics and the retrieved 10-K / PTR passages arrive first (`POST /api/ask/stream`, `context` event), before any generated text |
| `live-ask-complete.png` | The completed streamed answer from Gemma 3 1B with `[F]` and `[n]` citations linked to the facts and passages |

The first capture of the day hit a cold trade-matcher (Cloud Run scales to zero): the directory showed "Trade data is temporarily unavailable" with **Try again**, which is the designed error state, and recovered on retry once the model had loaded.

Fixture-backed captures of every UI state (outages, empty search, snapshot change, Stop/Retry, 375 px layout), a streaming walkthrough video and a server-sent-events timing trace are in [`../../evidence/frontend-react/`](../../evidence/frontend-react/), produced by `npm run evidence` in `src/frontend-app` and labeled "Demo data · fixture-backed" on screen.

CI evidence: every run on the `milestone4` branch and every pull request to `main` publishes coverage per service in the run summary and as artifacts (see [`../../TESTING.md#ci`](../../TESTING.md#ci)).
