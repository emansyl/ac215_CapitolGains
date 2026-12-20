#!/usr/bin/env bash
# Prepare the GCP half of a Cloud Run domain mapping. DNS remains under your control in Cloudflare.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
action=${1:-status}
domain=${2:?usage: bash map_domain.sh create|status YOUR_DOMAIN}
[[ $domain =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ && $domain != *..* ]] || { echo 'Use a hostname without a scheme, port or path.' >&2; exit 1; }
case "$action" in
  create)
    gcloud beta run domain-mappings create --service frontend-app --domain "$domain" --region "$REGION" --project "$PROJECT_ID"
    ;;
  status) ;;
  *) echo 'Choose create or status.' >&2; exit 1 ;;
esac
gcloud beta run domain-mappings describe --domain "$domain" --region "$REGION" --project "$PROJECT_ID" \
  --format='yaml(status.conditions,status.resourceRecords)'
