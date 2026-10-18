#!/usr/bin/env bash
# Pull data for the 5 example stocks into data/raw/ without Docker. SEC requires a contact email on every request.
set -euo pipefail
: "${SEC_USER_AGENT:?Set it first, e.g. export SEC_USER_AGENT=\"CapitolGains AC215 you@school.edu\"}"
cd "$(dirname "$0")/../src/data-collector" && uv run pull_data.py && uv run make_data_doc.py
