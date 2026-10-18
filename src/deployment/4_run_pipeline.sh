#!/usr/bin/env bash
# Run the two batch steps in order: pull data into the bucket, then chunk + embed into the database.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
gcloud run jobs execute data-collector --region "$REGION" --wait
gcloud run jobs execute data-processor --region "$REGION" --wait
echo "Data snapshot: $(gcloud storage cat "gs://$BUCKET/raw/manifest.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["snapshot_id"])')"
