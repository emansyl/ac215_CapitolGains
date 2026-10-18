# data/

Data pulled by the `data-collector` container (or `scripts/setup_data.sh`) for the 5 example stocks
(AAPL, MSFT, NVDA, AMZN, JPM). Everything here except this README is
gitignored. Run the setup script after cloning to fill it.

```
data/raw/
├── manifest.json                   every file: source URL, metadata, SHA-256 + the data snapshot ID
├── xbrl/<TICKER>.json              SEC Company Facts (all reported numbers)
├── 10k/<TICKER>/<report_date>.htm  5 most recent 10-Ks from EDGAR
└── house/
    ├── <year>FD.xml                House Clerk disclosure index for this year
    └── ptr-pdfs/<year>/<DocID>.pdf newest PTRs that mention one of the 5 tickers
```
