# End-to-end RAG example

One question goes through the whole flow: **question -> embed (model-deploy) -> 5 nearest chunks (pgvector) -> answer citing them (llm, Gemma 3 1B)**. Both examples below are copied from a real run of `docker compose up --build` on 2026-10-18; nothing is edited. Screenshot of the first one in the app: [`evidence/app_ask_answer.png`](evidence/app_ask_answer.png).

Rerun them yourself after starting the pipeline, with the `curl` commands shown. The model runs at temperature 0, so the same chunks give the same answer.

## Example 1: Congressional trades (works)

**Input**

```bash
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"query": "Who in Congress sold Microsoft stock?"}'
```

**Retrieved context** (top 5 by cosine similarity, data snapshot `79cd94674f58`)

| # | Type | Source | Similarity | Text (first 220 characters) |
| --- | --- | --- | --- | --- |
| [1] | 10-K MSFT | [10k/MSFT/2026-06-30.htm](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm) | 0.744 | 98052-6399 ( 425 ) 882-8080 www.microsoft.com/investor Securities registered pursuant to Section 12(b) of the Act: Title of each class Trading Symbol Name of exchange on which registered Common stock, $ 0.00000625 par va... |
| [2] | ptr  | [house/ptr-pdfs/2026/20035390.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035390.pdf) | 0.736 | [ST] S (partial) 08/20/2026 09/04/2026 $1,001 - $15,000 F S : New S O : 150 Main Street Trust > Bank of America Microsoft Corporation - Common Stock (MSFT) [ST] P 08/18/2026 09/04/2026 $15,001 - $50,000 F S : New S O : 1... |
| [3] | 10-K MSFT | [10k/MSFT/2026-06-30.htm](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm) | 0.729 | of Shareholders to be held on December 8, 2026 are incorporated by reference into Part III. MICROSOFT CORPORATION FORM 10-K For the Fiscal Year Ended June 30, 2026 INDEX Page PART I Item 1. Business 3 Information about o... |
| [4] | 10-K MSFT | [10k/MSFT/2026-06-30.htm](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm) | 0.724 | 10-K UNITED STATES SECURITIES AND EXCHANGE COMMISSION Washington, D.C. 20549 FORM 10-K ☒ ANNUAL REPORT PURSUANT TO SECTION 13 OR 15(d) OF THE SECURITIES EXCHANGE ACT OF 1934 For the Fiscal Year Ended June 30 , 2026 OR ☐ ... |
| [5] | ptr  | [house/ptr-pdfs/2026/20035558.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035558.pdf) | 0.723 | P T R Clerk of the House of Representatives • Legislative Resource Center • B81 Cannon Building • Washington, DC 20515 F I Name: Hon. Michael Rulli Status: Member State/District: OH06 T ID Owner Asset Transaction Type Da... |

**Answer** (gemma3:1b)

> According to the provided passages, Hon. Michael Rulli in the House of Representatives sold Microsoft stock. [5]

Full response: [`docs/evidence/ask_example.json`](evidence/ask_example.json)

**Is it right?** Yes. Chunk [5] is Rep. Michael Rulli's PTR: "Microsoft Corporation - Common Stock (MSFT) [ST] S (partial) 09/28/2026", which is a partial sale. But the answer is **incomplete**: 3 of the 5 slots went to Microsoft 10-K cover-page chunks that only match on the company name, and chunk [2] (Rep. Gilbert Cisneros) shows an MSFT *purchase* (`P`), not a sale. Other members in `docs/DATA.md` also traded MSFT. A question like this needs the parsed trades table (TODO.md), not free-text search.

## Example 2: 10-K risk factors (fails in an instructive way)

**Input**

```bash
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"query": "What supply chain risks does NVIDIA describe?"}'
```

**Retrieved context** (top 5 by cosine similarity, data snapshot `79cd94674f58`)

| # | Type | Source | Similarity | Text (first 220 characters) |
| --- | --- | --- | --- | --- |
| [1] | 10-K MSFT | [10k/MSFT/2026-06-30.htm](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm) | 0.784 | products such as XBOX consoles, Surface devices, and other hardware are similarly subject to supply chain challenges and disruptions, resulting in shortages which could adversely affect our business, operations, financia... |
| [2] | 10-K NVDA | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.779 | The USG may also impose export controls on our networking products, such as high-speed network interconnects, to limit the ability of downstream parties to create large clusters for frontier model training. Export contro... |
| [3] | 10-K NVDA | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.777 | to offer standalone software solutions, including NVIDIA AI Enterprise, NVIDIA Omniverse, NVIDIA DRIVE, and other software products. These business models or strategies may not be successful, and we may fail to sell any ... |
| [4] | 10-K NVDA | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.752 | In addition, as the performance of the gaming GPUs increases over time, export controls may have a greater impact on our ability to compete in markets subject to those controls. Export controls may disrupt our supply and... |
| [5] | 10-K AAPL | [10k/AAPL/2025-09-27.htm](https://www.sec.gov/Archives/edgar/data/320193/000032019325000079/aapl-20250927.htm) | 0.749 | its global supply chain are dependent on complex information technology systems and are exposed to information technology system failures or network disruptions caused by natural disasters, accidents, power disruptions, ... |

**Answer** (gemma3:1b)

> Here’s the answer to your question, based solely on the provided passages:
> >
> > NVIDIA describes supply chain challenges and disruptions, including shortages, outages, and capacity constraints, which could adversely affect their business, operations, financial condition, and results of operations. [1]

Full response: [`docs/evidence/ask_example_10k.json`](evidence/ask_example_10k.json)

**Is it right?** **No.** The answer credits NVIDIA with the supply-chain sentence in chunk [1], but [1] is from **Microsoft's** 10-K (Xbox and Surface hardware). The NVIDIA chunks [2]-[4] are about export controls. Retrieval found text that is semantically close but from the wrong company, and the 1B model didn't notice.

## What we learned and what's next

1. **Filter retrieval by ticker.** The report page is always about one company, so `/api/ask` should add `WHERE ticker = $1` (or the PTRs that mention it). That alone fixes Example 2.
2. **Drop boilerplate before embedding.** 10-K cover pages and tables of contents match almost any question about the company (Example 1). Splitting by Item 1/1A/7 (planned in MS1) removes them.
3. **Trades are structured data, not prose.** "Who sold X" should be answered from the parsed trades table, with RAG reserved for 10-K text.
4. **Check citations automatically.** Each cited chunk's ticker should match the company named in the sentence; MS1's evaluation plan (RAGAS + 100 hand checks) will measure this.
5. **1B is small.** It's free and runs on 4 CPUs (~6 s per answer here), but it follows instructions loosely: a one-word prompt change flipped Example 1 to "the sources don't answer this". A bigger model (Gemma 3 4B, or Gemini via Vertex AI) is the comparison for MS3.
