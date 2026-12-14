# Building CapitolGains

How we connect House trade disclosures and company filings in a searchable, sourced application.

CapitolGains lets users browse stock trades reported by House members, inspect company financials, and ask questions about the underlying filings. We built it to reduce the work required to connect information published separately by the House Clerk and the Securities and Exchange Commission.

For example, answering “Which House members reported selling Microsoft stock?” requires finding the relevant transaction reports, extracting their rows, and identifying Microsoft across different asset descriptions. A filing might print the ticker `MSFT`, spell out the company name, or contain a scanned table that cannot be searched as text. Reading about Microsoft's business risks then requires a separate search through its annual report.

CapitolGains handles that document processing ahead of time and presents the results through a common interface. Users can follow a trade back to its disclosure, inspect the passages used in an answer, and see where a ticker match is uncertain.

This post explains the data and modeling choices behind the application, how those choices changed during development, and how the pieces fit together in the deployed system.

## Connecting the disclosures

The application uses two public data sources with different structures:

- **House periodic transaction reports** contain asset descriptions, transaction types, dates, and disclosed dollar ranges. They arrive as individual PDFs, including scanned forms.
- **SEC filings** provide structured company financial facts through XBRL and narrative disclosures through annual 10-K reports.

Connecting these sources makes it possible to move from a member's reported trade to the company's financial history and filing text. For journalists, researchers, and other readers, that removes several document-handling steps from an investigation while preserving access to the original records.

We initially supported company reports for five tickers: AAPL, AMZN, JPM, MSFT, and NVDA. This kept collection, processing, and answer inspection manageable while we built the complete application. Trade browsing later expanded beyond those five companies; detailed financial reports and filing Q&A retain that initial scope.

## Building the data pipeline

The first version followed a single company-report design: financial indicators, historical trends, House trades, and an Ask box. Before expanding the interface, we needed a repeatable path from downloaded documents to a working report.

We separated collection, processing, embedding, and serving into containers and connected them with Docker Compose. A developer could start the pipeline with `docker compose up --build`, inspect each stage independently, and rerun it without repeating completed work.

For storage, we chose PostgreSQL with pgvector. This let us keep structured reports and semantic-search vectors in one database. The processor extracts relevant filing text, divides it into passages, requests embeddings from a separate service, and loads the passages and vectors into PostgreSQL.

We limited annual-report retrieval to the latest 10-K for each company and its business, risk-factor, and management-discussion sections. Processing every available annual report would have increased embedding time before we had validated the retrieval experience. The [early development notes](MILESTONE2_HANDOFF.md) record this scope decision.

Each download also receives a content hash and an entry in a manifest. Processed records carry a data version, which allows us to identify the input snapshot and determine when stored results need rebuilding.

## Matching trades to companies

The initial parser found trades that printed a recognizable ticker. Supporting the broader filing archive required handling both scanned documents and descriptions without symbols.

For scanned reports, we added optical character recognition (OCR). Many forms were sideways, so we ran recognition across four orientations and selected the one with the most confident words. We also removed table grid lines, which interfered with dates and row boundaries. In the documented corpus, these changes recovered usable text from 94 of 122 scans and increased extracted trade rows from 11,205 to 20,509.

For descriptions without tickers, we built a two-stage matcher. A fuzzy search against the SEC company list retrieves five candidate companies. A fine-tuned Qwen2.5-0.5B model then reads the asset description and shortlist to produce a match. For example, an asset described as `Alphabet Inc. CL A` needs to be resolved to a symbol before it can appear under the correct company.

The shortlist was necessary because a fine-tune without retrieval reached only about 0.28 validation F1. Supplying candidate names and symbols gave the small model information it could not reliably recover from its weights.

We generated training examples from rows that already printed a ticker: remove the symbol from the input and train the model to recover it. This avoided a separate paid labeling step. We held out entire companies during evaluation so repeated descriptions of the same company could not appear in both training and test data. LoRA, which trains a small subset of parameters, kept fine-tuning practical for a model we could also serve on CPU.

The matcher increased coverage, with a measurable quality tradeoff:

| Metric on the documented 330-example test set | Rule baseline | Fine-tuned matcher |
| --- | --- | --- |
| Confident prediction coverage | 36% | 91% |
| Accuracy of confident predictions | 97.5% | 97.7% |
| Overall F1 | 0.871 | 0.840 |
| Wrong-ticker rate | 4.2% | 10.0% |

The model returned substantially more confident predictions at similar accuracy within that subset, while overall F1 and wrong-ticker rate worsened. We retained uncertainty markers in the interface so users could distinguish those cases.

Separating retrieval errors from selection errors clarified what to improve next. In the analyzed fine-tuned run, 89% of ticker errors occurred when the correct ticker was missing from the shortlist. Adding historical and OTC symbols would address those failures more directly than increasing model size. The [matcher documentation](../src/trade-matcher/README.md#results) includes the evaluation details.

## Designing the application around the available data

The broader trade dataset changed the navigation. A company-report landing page exposed only a small part of what users could browse, so we replaced the static frontend with React and made House Members the starting point. Company reports remained available as a second view.

The member directory leads to individual trade histories, with ticker and transaction filters. Filters and pagination are stored in the URL so Back restores the previous view. Pages also carry a prediction snapshot version; if the data changes between requests, the app resets pagination with a notice rather than combining pages from different snapshots.

For questions about filings, we use retrieval-augmented generation:

1. Embed the question and retrieve relevant passages for the selected companies.
2. Load financial facts and compute the relevant trade summary in code.
3. Provide that context to Gemma 3 1B through Ollama to generate a cited explanation.

We chose Gemma because it runs on CPU without a hosted-model API key. That made local setup easier, but its errors also influenced the design. Financial metrics are calculated from XBRL data in Python, and trade counts and dollar-range summaries are computed from records. For recognized factual trade lookups, the application now returns the computed summary directly, bypassing generation and older cached model answers.

The interface shows sources and computed facts before generated text arrives. Longer answers stream with Stop and Retry controls, and each section has its own loading, empty, and error states. A failed trade request therefore does not hide an otherwise available company report.

These choices make the evidence inspectable, although they do not guarantee that generated prose is correct. Gemma can still misread tables or attach a claim to the wrong passage. The [application design document](ms4/DESIGN.md) describes the flows and their limitations.

## Updating the application and models

The final development stage added repeatable deployment and model updates. GitHub Actions runs automated checks, builds container images, and deploys them with live smoke checks and rollback paths. The same application images support Cloud Run and Google Kubernetes Engine, with Cloud SQL providing persistent database storage.

Model updates use a six-step Vertex AI pipeline: collect filings, extract trades, build the dataset, train, evaluate for promotion, and produce batch predictions. Weights & Biases records training experiments. Weekly checks trigger retraining when at least 25 new filings accumulate, and selected training-code changes can also start a run.

A completed training run does not automatically replace the served model. Promotion requires an F1 floor, F1 at least as high as the current model's recorded score, and a wrong-ticker rate no more than one percentage point worse.

The December 8 run exercised that gate: the candidate scored 0.8252 F1 against the existing model's 0.8396, so the pipeline retained the existing model for new predictions. The run also exposed a workflow timeout: Vertex completed after the GitHub job stopped waiting, leaving API reloads unexecuted. We added a longer timeout and a resume path that can finish a completed run without paying for another training job. Recovery completed on December 13: [Retrain run 49170912354](https://github.com/emansyl/ac215_CapitolGains/actions/runs/49170912354) verified the existing pipeline, recorded the served model, and successfully reloaded the APIs on Cloud Run and GKE without starting another training job. The [lifecycle notes](ms5/README.md#retraining-recovery-and-remaining-submission-checks) document the completed recovery and its evidence.

## Executive summary: application design and architecture

CapitolGains organizes public disclosures around members, companies, and sourced questions. Batch processing prepares the records before users request them; application services retrieve those records and generate explanations where needed.

| Component | Responsibility |
| --- | --- |
| React and Express | Member browsing, company reports, API coordination, answer caching, and streamed responses. |
| Collection and processing jobs | Download filings, extract text and trade rows, compute financial reports, and record data versions. |
| PostgreSQL with pgvector | Store structured reports, filing passages, embeddings, and cached answers. |
| FastAPI model services | Generate BGE embeddings and serve trade matches and prediction snapshots. |
| Qwen and Gemma | Resolve asset descriptions to tickers and summarize retrieved filing evidence, respectively. |
| Delivery and training infrastructure | Docker Compose for local startup; Cloud Run and GKE for serving; Vertex AI and GitHub Actions for model updates and deployment. |

The current application combines trade browsing across the collected House disclosures with financial reports and filing Q&A for five companies. Further work centers on expanding ticker retrieval and company coverage, recovering the remaining scans, and improving answer quality and update verification.
