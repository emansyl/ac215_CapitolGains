# MS5 video: voiceover script (6:00)

Requirements (course MS5 page): a 6-minute MP4, at least 720p, covering the problem and solution, the technical architecture, a live demo, and challenges with how we solved them. The video is 50% of the MS5 grade.

Slide deck: https://claude.ai/artifact/WDCLh2Qeq8RWhxrequLbeS (Present mode; Share > Export gives PowerPoint or PDF).

**How we make it.** Sreya records the screen: the slide deck in Present mode plus the live demo. Everyone else records only their voice. Five speakers at 1:12 each makes 6:00. (At 1:15 each, the video would run 6:15, over the limit.)

| Time | Speaker | Section | On screen |
| --- | --- | --- | --- |
| 0:00-1:12 | Dixun | Problem and what CapitolGains does | Slides 1-3 |
| 1:12-2:24 | Daniel | Live demo | Slide 4, then the live site |
| 2:24-3:36 | Connor | Architecture and Kubernetes | Slides 5-6 |
| 3:36-4:48 | Emmanuel | Scaling and CI/CD | Terminal, slide 7, GitHub Actions |
| 4:48-6:00 | Sreya | ML workflow, challenges, results | Slides 8-10 |

## Recording your voiceover (everyone)

1. Find a quiet room. Use earbuds with a mic or your laptop mic, not speakerphone.
2. Record with QuickTime (File > New Audio Recording) or your phone's Voice Memos.
3. Read your lines below at a normal speaking pace. They're written to fit 1:12. If you run long, cut a sentence rather than speeding up.
4. Leave one second of silence at the start and end.
5. Name the file `NN-name.m4a` (for example `02-daniel.m4a`) and send it to Sreya.

## Putting it together (Sreya)

1. Open the slide deck and present it full screen. Record the screen at 1920x1080 (QuickTime: File > New Screen Recording).
2. Play each voiceover while you record that section, and move the slides or click through the demo to match the "On screen" cues.
3. For the demo, open the live site a few minutes early so no service is cold. On Cloud Run the trade-matcher scales to zero, and the first members request can fail once. Avoid revenue questions: the 1B model sometimes misreads tables.
4. In iMovie, put the five voiceovers in order on the audio track and line the screen clips up under them.
5. File > Export > 1080p, .mp4. Check it's 6:00 or less.

## 0:00-1:12 Dixun: the problem and the solution

**On screen:** slide 1 (cover) → slide 2 (problem) on "Since 2012" → slide 3 (what CapitolGains does) on "If you wanted to know".

> Hi, we're CapitolGains. Since 2012, members of Congress have had to publicly report their stock trades within 45 days. That sounds like transparency, but the reports are PDFs. Some are typed forms. Many are scanned paper, printed sideways, with handwriting in the margins. A single trade might just say "Alphabet Class A", with no ticker at all. In 2025 and 2026, House members filed 972 of these reports, and 122 of them were scans. Nobody reads them all, so in practice almost nobody does.
>
> If you wanted to know who in Congress sold Microsoft this year, you'd spend an afternoon opening PDFs. CapitolGains does that reading for you. It pulls every report, matches each trade to the right company, and puts it next to what the company itself says in its annual SEC filing. You can browse any member's trades, open a company report, or ask a question in plain English and get an answer with citations back to the source. Daniel will show you how it works.

## 1:12-2:24 Daniel: live demo

**On screen:** slide 4 for two seconds, then the live site: search a member and open their page → point at a "(?)" row and a "scanned" row → click the MSFT ticker → company report with a flagged decline → Ask "Who in Congress sold Microsoft stock?" and let it stream → click the first citation → Ask "Should I buy NVIDIA?".

> This is the live site. It opens on every House member with recorded trades. I'll search for a member and open their page. Each row is one trade: the date, the company, buy or sell, and the dollar range. This question mark means our model wasn't sure which company the filing meant, so we show that instead of guessing. And "scanned" means this trade came from a paper form we read with OCR.
>
> Clicking the ticker takes me to Microsoft's report, built from its 10-K: revenue, profit, five-year trends, with declines flagged. These numbers are computed in code, not written by a language model.
>
> Now the Ask box. "Who in Congress sold Microsoft stock?" First you see the computed facts: how many sales, the date range, who traded most. Then the answer streams in, and every sentence cites a passage. Clicking the first citation opens the exact text it came from. And if I ask "Should I buy NVIDIA?", it declines, because it doesn't give investment advice.

## 2:24-3:36 Connor: architecture and Kubernetes

**On screen:** slide 5 (architecture diagram) → slide 6 (four services) on "All of this runs on Kubernetes". Optional: a few seconds of `kubectl get pods -n capitolgains` at the end.

> Here's how it fits together. Two pipelines feed one app. The first handles trades. We download each PDF and pull out the text, or run OCR on the scans. For every trade, a fuzzy match against the SEC's list of companies gives five candidates, and a small model we fine-tuned, Qwen 2.5 with half a billion parameters, picks one, or says it's unsure. The second pipeline handles filings. We split each 10-K into passages, turn them into embeddings, and store them in Postgres with pgvector. When you ask a question, we retrieve the relevant passages first, and only then does a small language model, Gemma 3 1B, write an answer from what was retrieved.
>
> All of this runs on Kubernetes on Google Cloud. The cluster has four services: the website, the embedding model, the language model, and the trade matcher. The website sits behind a load balancer, and every pod reaches the database through a secure proxy. The same containers also run on Cloud Run, so the site stays up either way.

## 3:36-4:48 Emmanuel: scaling and CI/CD

**On screen:** the terminal running `src/deployment/k8s_scale_demo.sh` (2 → 5 → 2 pods, requests per pod) → slide 7 (CI/CD) on "Deployment is fully automatic" → the GitHub Actions Deploy run with its CI, Cloud Run and GKE jobs.

> Scaling the cluster is one command. Here we scale the website from two pods to five. Each response carries the name of the pod that served it, so you can watch requests spread across the new pods. Then we scale back down to two, and the traffic settles back onto them.
>
> Deployment is fully automatic. Every pull request runs more than 500 tests: unit tests for every service, integration tests against a real database, and browser tests that click through the site. Code coverage has to stay above 70 percent, and ours is between 92 and 100. When a pull request merges into main, GitHub Actions builds new images, deploys them to Cloud Run and to the Kubernetes cluster, and then smoke-tests the live site. If that check fails, it rolls everything back to the previous version on its own. Those checks earned their keep: a security advisory published the week of our final merge blocked a deploy until we upgraded the affected package, and the live site never broke.

## 4:48-6:00 Sreya: ML workflow, challenges, results

**On screen:** slide 8 (ML workflow) → slide 9 (challenges) on "Three things were hard" → slide 10 (results and QR code) on "The result".

> The model keeps itself current. Every Monday, a job counts new filings. Once 25 or more have arrived, it reruns our Vertex AI pipeline: download, extract, train, and evaluate. The new model only replaces the old one if it scores at least as well on filings it has never seen, and doesn't get more tickers wrong.
>
> Three things were hard. Scanned forms are sideways, and grid lines cut through every date, so we try all four rotations and erase the grid. That recovered 94 of 122 scans and nearly doubled our data to over 20,000 trades. We also had no labels, so we hid the tickers members printed themselves and trained the model to recover them. And when we studied the model's mistakes, 89 percent came from the right company missing from the five candidates, so the fix is a better list, not a bigger model.
>
> The result: a rule-based matcher could confidently label 36 percent of trades. Ours labels 91 percent, at about 98 percent accuracy. Scan the code to try it.
