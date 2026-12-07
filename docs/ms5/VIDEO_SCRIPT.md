# MS5 video: script and speakers (6:00)

Requirements: 6 minutes, MP4, at least 720p. It must cover the problem and solution, the technical architecture, a live demo, and challenges with how we solved them. The video is 50% of the MS5 grade.

Each speaker records their own section (QuickTime: File > New Screen Recording, 1920x1080, or a Zoom local recording), then one person joins the clips in iMovie. At a normal pace the lines below fill each slot; trim rather than speed up.

| Time | Speaker | Section | Length |
| --- | --- | --- | --- |
| 0:00-1:10 | Dixun | Problem and solution | 70 s |
| 1:10-2:40 | Daniel | Live demo | 90 s |
| 2:40-3:40 | Connor | Architecture and Kubernetes | 60 s |
| 3:40-4:20 | Emmanuel | Scaling and CI/CD | 40 s |
| 4:20-5:40 | Sreya | ML workflow and challenges | 80 s |
| 5:40-6:00 | Emmanuel | Results and close | 20 s |

Before recording:
- Open the live site a few minutes ahead, so no service is cold. On Cloud Run the trade-matcher scales to zero, and the first members request can fail once.
- Use the Ask question below. It's the one we've checked end to end. Avoid revenue questions: the 1B model sometimes misreads tables.

## 0:00-0:40 Problem (Dixun)

**On screen:** a scanned House PTR PDF, sideways; then a typed one, zoomed on a trade line with no ticker.

> Since 2012, members of Congress have had to report their stock trades within 45 days. The reports are public, but they're PDFs. Some are typed forms. Many are scanned paper, printed sideways, with handwriting in the margins. A trade might just say "Alphabet Class A", with no ticker at all. In 2025 and 2026, House members filed 972 of these reports. Nobody reads them all, so in practice almost nobody does. If you wanted to know who in Congress sold Microsoft this year, you'd spend an afternoon opening PDFs.

## 0:40-1:10 Solution (Dixun)

**On screen:** the live site's home page (House members directory).

> CapitolGains reads every one of those reports, matches each trade to the right company, and puts it next to what the company itself says in its SEC filings. You can browse any member's trades, open a company report, or ask a question in plain English and get an answer with citations back to the source. Daniel will show you.

## 1:10-2:40 Live demo (Daniel)

**On screen, in order:** search a member and open their page; point at a "(?)" row and a "scanned" row; click the MSFT ticker; company report (KPIs, trend, a flagged decline); Ask "Who in Congress sold Microsoft stock?", let it stream, click the first citation; Ask "Should I buy NVDA?".

> This is the live site. It opens on every House member with recorded trades. I'll search for a member and open their page. Each row is one trade: the date, the company, buy or sell, and the dollar range. This question mark means our model wasn't sure which company the filing meant, so we show that instead of guessing. And "scanned" means this trade came from a paper form we read with OCR. Every row links back to the original filing.
>
> Clicking the ticker takes me to the company. Microsoft's report comes from its annual 10-K: revenue, profit, five-year trends, with declines flagged. These numbers are computed in code, not written by a language model.
>
> Now the Ask box. "Who in Congress sold Microsoft stock?" First you see the computed facts: how many sales, the date range, who traded most. Then the answer streams in, and every sentence cites a passage. Clicking the first citation opens the exact text it came from.
>
> Last one: "Should I buy NVIDIA?" It declines, because it doesn't give investment advice. That's a guardrail we test on every change.

## 2:40-3:40 Architecture and Kubernetes (Connor)

**On screen:** `docs/ms5/architecture.png`, then a terminal running `kubectl get pods,svc -n capitolgains`.

> Here's how it fits together. Two pipelines feed one app. For trades, we download each PDF and pull out the text, or run OCR on the scans. For every trade, a fuzzy match against the SEC's company list gives five candidates, and a small model we fine-tuned, Qwen 2.5 with half a billion parameters, picks one, or says it's unsure. For filings, we split each 10-K into passages, embed them, and store them in Postgres with pgvector. When you ask a question, we retrieve first, and only then does a small model, Gemma 3 1B, write an answer from what was retrieved.
>
> All of this runs on Kubernetes on Google Cloud. This is the cluster running right now: four services, with the website behind a load balancer and a secure proxy to the database. The same containers also run on Cloud Run, so the site stays up either way.

## 3:40-4:20 Scaling and CI/CD (Emmanuel)

**On screen:** a terminal running `src/deployment/k8s_scale_demo.sh` (2 -> 5 -> 2 replicas, requests per pod); then the GitHub Actions Deploy run showing the CI -> Cloud Run -> GKE jobs.

> Scaling is one command. We scale the frontend from two pods to five. Each response says which pod served it, so you can see requests spread across the new pods, then collapse back when we scale down to two.
>
> Deployment is automatic. Every merge to main runs more than 500 tests, builds the images, deploys to Cloud Run and to the cluster, then smoke-tests the live site. If that check fails, it rolls back to the previous version on its own.

## 4:20-4:50 ML workflow (Sreya)

**On screen:** the Retrain workflow run summary ("N new filings"), then the Vertex AI pipeline graph with its 6 steps.

> The model keeps itself current. Every Monday a job counts new filings on the House website. Once 25 or more have arrived, it reruns the whole Vertex AI pipeline: download, extract, train, evaluate. The new model only replaces the old one if it scores at least as well on filings it has never seen, and doesn't get more tickers wrong. Otherwise, the current model stays.

## 4:50-5:40 Challenges (Sreya)

**On screen:** a before/after OCR crop (grid lines garbling a date), then the retrieval-vs-selection numbers.

> Three things were hard. First, scanned forms. They're usually sideways, and the table's grid lines cut through every date. We try all four rotations, erase the grid, and anchor rows on dates. That recovered 94 of 122 scans and took us from about 11,000 trades to over 20,000.
>
> Second, we had no labels. So we used filings where the member printed the ticker themselves: hide it, and train the model to recover it. That gave us thousands of examples without labelling anything by hand.
>
> Third, when we looked at the model's mistakes, 89% happened because the right company wasn't among the five candidates at all. A bigger model wouldn't fix that. A better candidate list will.

## 5:40-6:00 Results and close (Emmanuel)

**On screen:** the showcase QR code (`docs/ms5/showcase_qr.png`) and the team's names.

> The result: a rule-based matcher could confidently label 36% of trades. Our model labels 91%, at about 98% accuracy. Next, we want to cover the Senate and flag trades made right before big company news. Scan the code to try it yourself.

Export: QuickTime or iMovie, File > Export > 1080p (or 720p), .mp4. Check the length is 6:00 or less.
