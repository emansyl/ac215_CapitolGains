#!/usr/bin/env bash
# Pull data for the 5 example stocks into data/raw/. SEC requires a contact email on every request.
set -euo pipefail
: "${SEC_USER_AGENT:?Set it first, e.g. export SEC_USER_AGENT=\"CapitolGains AC215 you@school.edu\"}"
cd "$(dirname "$0")/.." && uv run scripts/pull_data.py
