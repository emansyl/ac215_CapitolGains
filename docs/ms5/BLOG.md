# What is Congress trading? We built a tool that reads the paperwork so you don't have to

*CapitolGains, AC215 final project. Live demo: https://frontend-app-64dmk7w5la-uc.a.run.app*

Since 2012, the STOCK Act has required members of Congress to report their stock trades within 45 days. The reports are public, which sounds like transparency. In practice it isn't.

The House posts each report as a PDF. Some are typed forms. Many are scanned paper, printed sideways, with handwriting in the margins. A single trade looks like `MICROSOFT CORP - COMMON STOCK (MSFT) P 03/14/2025 $15,001 - $50,000`, and that line is one of the clean ones. Others say `Alphabet Inc. CL A` with no ticker, or a bond, or a fund with a name close to a company's. In 2025 and 2026 alone, House members filed 972 of these reports. Reading them all is nobody's job, so mostly nobody does.

We wanted to answer simple questions: *Who in Congress sold Microsoft this year? What does Microsoft itself say its risks are?* With CapitolGains, that takes one search box instead of an afternoon of PDFs.

![The members page: every House member with recorded trades](../evidence/frontend-react/desktop-members-directory.png)

## What it does

You open the site and see every House member with recorded trades. Click one and you get their trades as a clean table: date, company, buy or sell, dollar range. Open a company and you get a short report from its annual 10-K filing with the SEC: revenue, profit and multi-year trends. Then there's the Ask box. Type "Who in Congress sold Microsoft stock?" and an answer appears word by word, with numbered citations back to the filings it came from.

![An answer streaming in, with its sources](../ms4/evidence/live-ask-complete.png)

## How it works

There are three hard parts.

**1. Getting the trades out of the PDFs.** Typed reports have text we can extract directly. For the 122 scanned ones we use optical character recognition. Paper forms are usually sideways, so we try all four rotations and keep the one where the most words come out readable. We erase the table's grid lines, because they cut through every row. That recovered 94 of the 122 scans, raising the count from about 11,000 trades to 20,509.

**2. Turning "Alphabet Inc. CL A" into a ticker.** This is where machine learning comes in. First a simple matcher looks the name up in the SEC's list of companies and keeps the five closest candidates. Then a small fine-tuned language model (Qwen2.5, 0.5 billion parameters) picks the right one or says it isn't sure. We trained it on reports where the member had printed the ticker themselves: hide the ticker, ask the model to recover it, check the answer. That gave us thousands of labelled examples without hand-labelling anything. The result: the old rule-based matcher could only confidently label 36% of trades; the model labels 91% with about 98% accuracy. When it isn't sure, the site shows a "(?)" instead of guessing.

**3. Answering questions honestly.** The Ask box doesn't let a language model make things up. We split each company's 10-K into passages and store them in a searchable database. A question first retrieves the relevant passages and matching trades; only then does a small model (Gemma 3, 1 billion parameters) write an answer from them, citing each one. Numbers like revenue are calculated in code, not by the model. If the question asks for investment advice, the app declines.

![Architecture: PDFs and SEC filings flow through extraction, the trade matcher and the database to the web app](architecture.png)

## Keeping it running

Every change runs more than 500 automated tests before merging. Each merge deploys automatically to Google Cloud (Kubernetes and Cloud Run) and checks the live site afterwards. If that check fails, it rolls back to the previous version.

The model retrains itself too. Every Monday a job counts new filings on the House website, and once 25 or more have arrived it reruns the whole pipeline: download, extract, train, evaluate. The new model replaces the old one only if it scores at least as well on held-out data and doesn't get more tickers wrong. Otherwise the current model stays.

## What we learned, and what's next

The model's biggest weakness turned out not to be the model. Almost all of its mistakes happen when the right company isn't among the five candidates at all: small foreign companies traded over the counter, or companies that have since changed names. A bigger model wouldn't fix that. A better candidate list would.

Next we want to cover the Senate and flag trades made shortly before big company news. The data is public. Now it is also readable.

*Team: Connor Elkin, Daniel Schwartz, Dixun Cui, Emmanuel Sylvester, Sreya Chagarlamudi.*
