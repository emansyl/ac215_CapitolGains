# Scripts

- `run_tests.sh`: runs every service's tests (pytest for data-collector and data-processor; `node --test` for frontend-app).
- `setup_data.sh`: pulls the data **without Docker** by running `src/data-collector/pull_data.py`, then writes `docs/DATA.md`. The normal path is `docker compose up --build` (see the main README).

```bash
export SEC_USER_AGENT="CapitolGains AC215 your.name@school.edu"
scripts/setup_data.sh            # REFRESH=1 scripts/setup_data.sh to re-download
```
