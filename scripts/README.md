# Data scripts

`pull_data.py` pulls data for 5 example stocks (AAPL, MSFT, NVDA, AMZN, JPM)
from the three MS1 sources into `data/raw/`: SEC XBRL Company Facts, EDGAR
10-Ks, and House Clerk trade reports (PTRs).

## Setup after cloning

Needs [uv](https://docs.astral.sh/uv/). No API keys: all sources are public.
SEC requires your name and contact email on every request.

```bash
export SEC_USER_AGENT="CapitolGains AC215 your.name@school.edu"
scripts/setup_data.sh
```

If `data/raw/` already has data, the pull is skipped. To re-download, run `REFRESH=1 scripts/setup_data.sh`.
