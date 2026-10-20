#!/usr/bin/env bash
# Delete the Cloud Run services/jobs (stops all compute charges). Keeps the bucket, images, secrets, and the
# Cloud SQL instance (which keeps billing ~$8-10/month; delete it with: gcloud sql instances delete capitolgains-db).
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
for s in frontend-app llm model-deploy; do gcloud run services delete "$s" --region "$REGION" --quiet || true; done
for j in data-collector data-processor; do gcloud run jobs delete "$j" --region "$REGION" --quiet || true; done
