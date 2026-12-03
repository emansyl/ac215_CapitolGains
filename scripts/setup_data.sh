#!/usr/bin/env bash
# Pull data for the 5 example stocks into data/raw/ without Docker. SEC asks for a contact email on every request;
# pull_data.py uses a project default unless SEC_USER_AGENT is set.
set -euo pipefail
cd "$(dirname "$0")/../src/data-collector" && uv run pull_data.py && uv run make_data_doc.py
