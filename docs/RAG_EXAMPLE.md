# End-to-end RAG example

One question goes through the whole flow:

**question → pick the ticker → embed (model-deploy) → 5 nearest chunks for that ticker (pgvector) + the ticker's exact numbers `[F]` (reports table) → answer citing them (llm, Gemma 3 1B)**

All three examples are copied from a fresh clone of `milestone2` run with `docker compose up --build` on 2026-10-19 (data snapshot `139f9cc7e3db`); nothing is edited. Screenshot of the first one in the app: [`evidence/app_ask_answer.png`](evidence/app_ask_answer.png).

Rerun them after starting the pipeline with the `curl` commands shown. The model runs at temperature 0 with a fixed seed, so repeated calls give the same answer. One caveat we saw: the **first** answer after the model container starts can differ from later ones (on this run it named Rep. Kevin Hern with the wrong date before settling on the answer below), so warm the model up with one question before a demo.

## What changed since the first version (Oct 18)

The first version (see git history of this file) had two failures, and both are fixed:

1. **Cover pages crowded out real passages.** For "Who in Congress sold Microsoft stock?", 3 of the 5 results were Microsoft's 10-K cover page and table of contents. Now only 10-K **Items 1, 1A and 7** are embedded (4,653 chunks → 1,556).
2. **Wrong company.** For "What supply chain risks does NVIDIA describe?", the top result was Microsoft's Xbox/Surface paragraph (similarity 0.78), and the model credited it to NVIDIA. Now retrieval is **filtered to one ticker**: the ticker or company named in the question, else the report open on the page.

We also stopped asking the model to do arithmetic: the prompt now starts with `[F]`, the ticker's numbers computed in Python from SEC XBRL (`src/data-processor/report_data.py`).

## Example 1: Congressional trades

```bash
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"query": "Who in Congress sold Microsoft stock?"}'
```

**Ticker:** `MSFT` (from "Microsoft" in the question). Because the question is about trading, `[F]` also lists the newest 10 House trades parsed from the PTRs:

    MICROSOFT CORPORATION (MSFT) numbers from SEC XBRL, by fiscal year:
    Revenue: FY2022 $198.3B, FY2023 $211.9B, FY2024 $245.1B, FY2025 $281.7B, FY2026 $331.8B.
    Net income: FY2022 $72.7B, FY2023 $72.4B, FY2024 $88.1B, FY2025 $101.8B, FY2026 $133.7B.
    Net margin: FY2022 36.7%, FY2023 34.1%, FY2024 36.0%, FY2025 36.1%, FY2026 40.3%.
    Operating cash flow: FY2022 $89.0B, FY2023 $87.6B, FY2024 $118.5B, FY2025 $136.2B, FY2026 $182.9B.
    Diluted EPS: FY2024 $11.80, FY2025 $13.64, FY2026 $17.95.
    Declines: Net margin fell 2.6 points in FY2023 (36.7% to 34.1%).
    House trades:
    Lisa McClain: buy of MSFT on 2026-09-30, $1,001 - $15,000, disclosed 12 days later.
    Michael Rulli: sell (partial) of MSFT on 2026-09-28, $1,001 - $15,000, disclosed 4 days later.
    Maria Elvira Salazar: sell (partial) of MSFT on 2026-09-24, $1,001 - $15,000, disclosed 13 days later.
    Cleo Fields: buy of MSFT on 2026-09-10, $1,001 - $15,000, disclosed 21 days later.
    Cleo Fields: buy of MSFT on 2026-09-10, $1,001 - $15,000, disclosed 21 days later.
    Thomas H. Kean: sell (partial) of MSFT on 2026-08-27, $15,001 - $50,000, disclosed 16 days later.
    David J. Taylor: sell of MSFT on 2026-08-26, $1,001 - $15,000, disclosed 10 days later.
    Kevin Hern: sell (partial) of MSFT on 2026-08-21, $15,001 - $50,000, disclosed 11 days later.
    Gilbert Cisneros: buy of MSFT on 2026-08-18, $15,001 - $50,000, disclosed 23 days later.
    Josh Gottheimer: buy of MSFT on 2026-08-14, $250,001 - $500,000, disclosed 31 days later.

**Retrieved context** (top 5 by cosine similarity, Microsoft only)

| # | Type | Source | Similarity | Text (first 200 characters) |
| --- | --- | --- | --- | --- |
| [1] | ptr | [house/ptr-pdfs/2026/20035390.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035390.pdf) | 0.736 | [ST] S (partial) 08/20/2026 09/04/2026 $1,001 - $15,000 F S : New S O : 150 Main Street Trust > Bank of America Microsoft Corporation - Common Stock (MSFT) [ST] P 08/18/2026 09/04/2026 $15,001 - $50,0... |
| [2] | ptr | [house/ptr-pdfs/2026/20035558.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035558.pdf) | 0.723 | P T R Clerk of the House of Representatives • Legislative Resource Center • B81 Cannon Building • Washington, DC 20515 F I Name: Hon. Michael Rulli Status: Member State/District: OH06 T ID Owner Asset... |
| [3] | ptr | [house/ptr-pdfs/2026/20035464.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035464.pdf) | 0.721 | 09/08/2026 $1,001 - $15,000 F S : New S O : Morgan Stanley - E*TRADE IRA Microsoft Corporation - Common Stock (MSFT) [ST] P 09/10/2026 09/10/2026 $1,001 - $15,000 F S : New S O : Morgan Stanley - E*TR... |
| [4] | ptr | [house/ptr-pdfs/2026/20035431.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035431.pdf) | 0.714 | $15,000 F S : New S O : Kean Family Partnership Microsoft Corporation - Common Stock (MSFT) [ST] S (partial) 08/27/2026 09/10/2026 $15,001 - $50,000 F S : New S O : State Street Bank & Trust Co. Filin... |
| [5] | ptr | [house/ptr-pdfs/2026/20035392.pdf](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035392.pdf) | 0.710 | 09/03/2026 $1,001 - $15,000 F S : New S O : David Taylor Trust > Schwab Joint Brokerage #1 (Home Grown) Microsoft Corporation - Common Stock (MSFT) [ST] S 08/26/2026 09/03/2026 $1,001 - $15,000 F S : ... |

**Answer** (gemma3:1b)

> According to the provided text, Thomas H. Kean sold Microsoft stock on 2026-08-27, for $15,001 - $50,000.

Full response: [`evidence/ask_example.json`](evidence/ask_example.json)

**Is it right?** Yes: Rep. Thomas H. Kean's PTR (chunk [4]) shows "Microsoft Corporation - Common Stock (MSFT) [ST] S (partial) 08/27/2026 ... $15,001 - $50,000". It's the same row in `[F]`. But it's **incomplete**: `[F]` lists 5 sales and the page's Congress tab shows 21 MSFT trades, and the 1B model named only one, without a citation. For "who traded X", the trades table on the page is the real answer; the model is the weak link (TODO.md).

## Example 2: 10-K risk factors

```bash
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"query": "What supply chain risks does NVIDIA describe?"}'
```

**Ticker:** `NVDA`. **Retrieved context** (NVIDIA only; 4 of 5 from Item 1A, Risk Factors)

| # | Type | Source | Similarity | Text (first 200 characters) |
| --- | --- | --- | --- | --- |
| [1] | 10-K NVDA Item 1A | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.795 | contractual disputes due to supply chain delays arising from climate change-related disruptions, which could result in increased litigation and costs. We also face risks related to business trends tha... |
| [2] | 10-K NVDA Item 1A | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.755 | third-party applications and models, including applications built on foundation models originating in China such as DeepSeek, Qwen, or KIMMI, could have a material impact on our business, operating re... |
| [3] | 10-K NVDA Item 1A | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.754 | used in servers containing our GPUs. The USG may also impose export controls on our networking products, such as high-speed network interconnects, to limit the ability of downstream parties to create ... |
| [4] | 10-K NVDA Item 1 | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.747 | infrastructure. Some of our direct customers include original equipment manufacturers, or OEMs, original device manufacturers, or 5 Table of Contents ODMs, system integrators and distributors which we... |
| [5] | 10-K NVDA Item 1A | [10k/NVDA/2026-01-25.htm](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm) | 0.744 | benefits. We also offer or plan to offer standalone software solutions, including NVIDIA AI Enterprise, NVIDIA Omniverse, NVIDIA DRIVE, and other software products. These business models or strategies... |

**Answer** (gemma3:1b)

> NVIDIA describes risks related to supply chain delays arising from climate change-related disruptions, which could result in increased litigation and costs. [F]

Full response: [`evidence/ask_example_10k.json`](evidence/ask_example_10k.json)

**Is it right?** The content is right and now comes from NVIDIA's own risk factors: chunk [1] says "contractual disputes due to supply chain delays arising from climate change-related disruptions, which could result in increased litigation and costs". The Microsoft mix-up is gone. Two problems remain: the citation should be [1], not [F], and the answer leaves out export controls (chunk [3]), which is the bigger supply risk in the filing.

## Example 3: numbers over time

```bash
curl -s localhost:3000/api/ask -H 'Content-Type: application/json' \
  -d '{"query": "Did Amazon\'s net income ever fall?"}'
```

**Ticker:** `AMZN`. **Exact numbers given to the model** (`[F]`, computed in Python, not by the model):

    AMAZON COM INC (AMZN) numbers from SEC XBRL, by fiscal year:
    Revenue: FY2021 $469.8B, FY2022 $514.0B, FY2023 $574.8B, FY2024 $638.0B, FY2025 $716.9B.
    Net income: FY2021 $33.4B, FY2022 -$2.7B, FY2023 $30.4B, FY2024 $59.2B, FY2025 $77.7B.
    Net margin: FY2021 7.1%, FY2022 -0.5%, FY2023 5.3%, FY2024 9.3%, FY2025 10.8%.
    Operating cash flow: FY2021 $46.3B, FY2022 $46.8B, FY2023 $84.9B, FY2024 $115.9B, FY2025 $139.5B.
    Diluted EPS: FY2023 $2.90, FY2024 $5.53, FY2025 $7.17.
    Declines: Net income turned negative in FY2022 ($33.4B to -$2.7B); Net margin fell 7.6 points in FY2022 (7.1% to -0.5%).

**Retrieved context** (Amazon only)

| # | Type | Source | Similarity | Text (first 200 characters) |
| --- | --- | --- | --- | --- |
| [1] | 10-K AMZN Item 7 | [10k/AMZN/2025-12-31.htm](https://www.sec.gov/Archives/edgar/data/1018724/000101872426000004/amzn-20251231.htm) | 0.707 | increased fulfillment and shipping costs. Changes in foreign exchange rates positively impacted operating income by $903 million in 2025. The increase in AWS operating income in 2025, compared to the ... |
| [2] | 10-K AMZN Item 1A | [10k/AMZN/2025-12-31.htm](https://www.sec.gov/Archives/edgar/data/1018724/000101872426000004/amzn-20251231.htm) | 0.682 | of any such controversy may be materially different from our expectations. For example, the Indian tax authority has asserted that tax applies to cloud services fees paid to 16 Table of Contents Amazo... |
| [3] | 10-K AMZN Item 7 | [10k/AMZN/2025-12-31.htm](https://www.sec.gov/Archives/edgar/data/1018724/000101872426000004/amzn-20251231.htm) | 0.680 | February 5, 2026, in our earnings release furnished on Form 8-K as set forth below. These forward-looking statements reflect Amazon.com’s expectations as of February 5, 2026, and are subject to substa... |
| [4] | 10-K AMZN Item 7 | [10k/AMZN/2025-12-31.htm](https://www.sec.gov/Archives/edgar/data/1018724/000101872426000004/amzn-20251231.htm) | 0.664 | 180 basis points from foreign exchange rates. • Operating income is expected to be between $16.5 billion and $21.5 billion, compared with $18.4 billion in first quarter 2025. This guidance includes ap... |
| [5] | 10-K AMZN Item 7 | [10k/AMZN/2025-12-31.htm](https://www.sec.gov/Archives/edgar/data/1018724/000101872426000004/amzn-20251231.htm) | 0.663 | sales primarily represent third-party seller fees, which includes commissions and any related fulfillment and shipping fees, AWS sales, advertising services, Amazon Prime membership fees, and certain ... |

**Answer** (gemma3:1b)

> Yes, in FY2022, Net income turned negative. [2]

Full response: [`evidence/ask_example_numbers.json`](evidence/ask_example_numbers.json)

**Is it right?** Yes: Amazon's net income went from $33.4B in FY2021 to a loss of $2.7B in FY2022. The model got it from the `Declines` line in `[F]`, not from the passages, so it should cite [F], not [2]. This is the case the TF asked about: the FY2025 10-K text doesn't mention the 2022 loss at all, but the 5-year numbers flag it.

## What we learned and what's next

1. **Numbers belong in code.** With `[F]` the model copies exact figures instead of computing them. When `[F]` was a long block, it misread Amazon's loss as "fell to $33.4 billion", so `[F]` is kept to a few short lines. The report page shows the same numbers and flags directly, so the model only adds sentences.
2. **Filter by ticker, and drop boilerplate.** These two changes fixed both failures from the first version.
3. **Trades are structured data.** "Who sold X" should be answered from the parsed trades table, with RAG reserved for 10-K text.
4. **Check citations automatically.** Examples 2 and 3 cite the wrong source. A check that each cited chunk supports its sentence (MS1's plan: RAGAS + 100 hand checks) will measure this.
5. **1B is small.** It's free and runs on 4 CPUs (a few seconds per answer), but it follows instructions loosely. A bigger model (Gemma 3 4B, or Gemini via Vertex AI) is the comparison for MS3.
