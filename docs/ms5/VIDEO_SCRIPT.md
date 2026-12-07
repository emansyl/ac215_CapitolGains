# MS5 video: script and shot list (6:00)

Requirements: 6 minutes, MP4, at least 720p. It must cover the problem and solution, the technical architecture, a live demo, and challenges with how we solved them. The video is 50% of the MS5 grade.

Record the screen at 1920x1080 (QuickTime: File > New Screen Recording; or Zoom with a local recording). Speak over it, or record each section separately and join them in iMovie. Speaker names are left blank for the team to fill in.

Before recording:
- Open the live site once a few minutes ahead, so no service is cold. On Cloud Run the trade-matcher scales to zero, and the first members request can fail once.
- Use the Ask question below. It's the one we've checked end to end.
- Avoid revenue questions: the 1B model sometimes misreads tables.

| Time | Section | On screen | Say (cue lines, not a script to read) | Speaker |
| --- | --- | --- | --- | --- |
| 0:00-0:40 | Problem | A scanned House PTR PDF, sideways, then a typed one | Congress has had to report stock trades since 2012. The reports are PDFs, many of them scans. 972 of them in 2025-26. Nobody can read them all, so nobody does. | |
| 0:40-1:10 | Solution | Live site home (members directory) | CapitolGains reads every report, matches each trade to a company, and lets you ask questions with cited answers. | |
| 1:10-2:40 | Live demo | 1. Members: pick a member and show the trades table, including a "(?)" row and a "scanned" row. 2. Companies: MSFT report, revenue trend, flagged decline. 3. Ask: "Who in Congress sold Microsoft stock?" Let it stream, then click a citation. 4. Ask "Should I buy NVDA?" to show the advice guardrail | "(?)" means the model wasn't sure, so it doesn't guess. Numbers are computed in code. Every sentence cites a passage. It declines investment advice. | |
| 2:40-3:40 | Architecture | `docs/ms5/architecture.png`, then `kubectl get pods -n capitolgains` | Two pipelines feed one app. Trades: PDF -> text or OCR -> 5 SEC candidates -> fine-tuned Qwen2.5-0.5B picks one. Filings: 10-K -> passages -> embeddings -> pgvector. Ask = retrieve first, then Gemma 3 1B writes from what was retrieved. Runs on GKE: 4 deployments, frontend behind a load balancer, Cloud SQL through the proxy sidecar. | |
| 3:40-4:20 | Scaling + CI/CD | Terminal running `src/deployment/k8s_scale_demo.sh` (2 -> 5 -> 2 replicas, with requests spread across pods); then a GitHub Actions run of Deploy showing the CI -> Cloud Run -> GKE jobs | Every merge to main runs the tests, deploys to Cloud Run and GKE, smoke-tests the live site, and rolls back if that fails. | |
| 4:20-4:50 | ML workflow | Retrain workflow run summary ("N new filings, retrain: ..."), then the Vertex pipeline graph with its 6 steps | Every Monday it counts new filings, and at 25+ the pipeline retrains. The new model ships only if test F1 is at least the current one's and wrong tickers don't rise. | |
| 4:50-5:40 | Challenges | Before/after OCR crop (grid lines garbling dates), then the retrieval-vs-selection numbers | 1. Scans: rotate 4 ways, erase grid lines, anchor rows on dates: 94 of 122 recovered, 11k -> 20.5k trades. 2. No labels: hide printed tickers and train the model to recover them. 3. The model's errors were retrieval misses (89%), not bad picks: the fix is a better candidate list, not a bigger model. 4. A 1B model invents numbers, so numbers come from code. | |
| 5:40-6:00 | Close | Showcase QR code (`docs/ms5/showcase_qr.png`) and team names | Results: sure coverage 36% -> 91% at ~98% accuracy. Next: the Senate, and flagging trades made just before news. | |

Export: QuickTime or iMovie, File > Export > 1080p (or 720p), .mp4. Check the length is 6:00 or less.
