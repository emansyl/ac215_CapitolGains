# CapitolGains

*Connecting House stock trade disclosures and company filings in a searchable, sourced application. AC215 final project. [Live demo](https://frontend-app-64dmk7w5la-uc.a.run.app).*

## Problem

House stock trade disclosures are public, but they are posted as individual PDFs that are difficult to parse at scale. Some are clean typed forms. Others are sideways paper scans or use vague asset names like `Alphabet Inc. CL A` with no ticker attached.

We built CapitolGains to make that archive searchable alongside company disclosures, so answering questions like “Who in Congress sold Microsoft stock?” or “What risks does Microsoft flag in its annual report?” takes a single query instead of digging through raw PDFs. Journalists, researchers, and other readers can follow results back to the original filings.

![House Members directory](../ms4/evidence/live-members-directory.png)

## Data

- **House trade reports:** An initial snapshot of 972 periodic transaction reports from 2025 and 2026, including 122 scanned PDFs.
- **Company filings:** Financial facts and annual reports from SEC EDGAR for Apple, Amazon, JPMorgan, Microsoft, and NVIDIA, plus the SEC's mapping of company names and tickers. Trade browsing extends beyond these five companies; detailed reports and filing Q&A retain this scope.

Downloads are stored alongside manifests and content hashes, which identify the source snapshots used in processing and training.

## Approach

*PDF extraction and OCR.* Typed reports are parsed directly, while scanned filings go through optical character recognition. Because paper forms frequently arrive sideways, we test all four rotations and keep whichever produces the most readable words. We also remove table grid lines that interfere with dates. Together, these fixes recovered 94 of the 122 scans and increased extracted trades from 11,205 to 20,509.

*Ticker resolution.* When a filing omits the ticker, a fuzzy matcher retrieves five candidates from the SEC company list. A small, fine-tuned Qwen model then produces a match or flags uncertainty. We generated training examples by masking printed tickers and training the model to recover the hidden symbol, avoiding a separate labeling service. Evaluation holds out entire companies to test unfamiliar names. Without the shortlist, the model performed poorly, confirming that retrieval was necessary.

*Grounded Q&A.* We divide annual reports into passages and index them in PostgreSQL with pgvector, which supports searching by meaning. Relevant passages and computed facts provide context for Gemma to draft a cited explanation. Financial metrics and trade summaries are calculated in code; recognized factual trade questions return the computed summary directly. Gemma runs on CPU without a hosted-model API key, but can still misread evidence, so users can inspect its sources.

## Development and architecture

We started with a company report page and five tickers to validate the complete pipeline. As trade coverage expanded, we added a React member directory and trade histories. PostgreSQL holds structured reports and search vectors together. Sources appear before streamed answers, with Stop and Retry controls.

![Data collection, trade matching, storage, and the web app](architecture.png)

Services run in containers on Google Kubernetes Engine and Cloud Run, backed by Cloud SQL. Automated tests, deployment checks, and rollback paths support application updates. A six-step Vertex AI pipeline collects filings, extracts trades, builds training data, trains, evaluates promotion, and produces predictions. Weekly checks trigger retraining after 25 new filings accumulate. Promotion requires a minimum evaluation score, performance at least matching the served model's recorded matching score, and a wrong-ticker rate no more than one percentage point worse.

## Results

| Metric | Before | After |
| --- | --- | --- |
| Confident prediction coverage | 36% | 91% |
| Scanned reports read | 0 of 122 | 94 of 122 |
| Trade rows extracted | 11,205 | 20,509 |

On 330 held-out examples, confident predictions were about 98% accurate. Broader coverage came with more errors overall: wrong-ticker rate rose from 4.2% to 10.0%. The UI marks uncertain matches with `(?)`.

![An answer with numbered sources](../ms4/evidence/live-ask-complete.png)

## What we learned

- **Improve retrieval before scaling the model.** In the analyzed run, 89% of ticker errors occurred when the correct company was absent from the shortlist.
- **Use labels already in the data.** Printed tickers supplied training examples without manual annotation.
- **Compute factual answers directly.** Small language models can misread tables even when given the correct numbers.

Next priorities are broader ticker retrieval, more company reports, and recovery of unreadable scans. Making disclosures easier to search and verify gives readers more time to investigate the records themselves.

*Team: Connor Elkin, Daniel Schwartz, Dixun Cui, Emmanuel Sylvester, Sreya Chagarlamudi.*
