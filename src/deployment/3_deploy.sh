#!/usr/bin/env bash
# Deploy the pipeline to Cloud Run. Everything scales to zero, so idle cost is ~$0 apart from Cloud SQL.
# The database is attached to frontend-app and data-processor as a Unix socket under /cloudsql/ (Cloud SQL connector).
#   model-deploy, llm   private services (only our service account can call them)
#   frontend-app        public service (the website)
#   data-collector, data-processor   Cloud Run Jobs, run on demand (./4_run_pipeline.sh)
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
TAG="${TAG:?Set TAG to the image tag printed by 2_build_images.sh}"
COMMON=(--project "$PROJECT_ID" --region "$REGION" --service-account "$RUNTIME_SA")
DESCRIBE=(--project "$PROJECT_ID" --region "$REGION")  # never rely on the ambient gcloud project
# Fail before modifying services if password setup has not been completed.
gcloud secrets versions access latest --secret "$SITE_AUTH_SECRET" --project "$PROJECT_ID" >/dev/null

gcloud run deploy model-deploy "${COMMON[@]}" --image "$IMAGE_PREFIX/model-deploy:$TAG" \
  --no-allow-unauthenticated --cpu 1 --memory 2Gi --min-instances 0 --max-instances 2
EMBEDDER_URL=$(gcloud run services describe model-deploy "${DESCRIBE[@]}" --format 'value(status.url)')

gcloud run deploy llm "${COMMON[@]}" --image "$IMAGE_PREFIX/llm:$TAG" \
  --no-allow-unauthenticated --cpu 4 --memory 4Gi --min-instances 0 --max-instances 2 --concurrency 4 --timeout 300
LLM_URL=$(gcloud run services describe llm "${DESCRIBE[@]}" --format 'value(status.url)')

# Jobs read/write the bucket as if it were the local ./data folder (Cloud Storage volume mount).
DATA_MOUNT=(--add-volume name=data,type=cloud-storage,bucket="$BUCKET" --add-volume-mount volume=data,mount-path=/app/data)
gcloud run jobs deploy data-collector "${COMMON[@]}" --image "$IMAGE_PREFIX/data-collector:$TAG" \
  "${DATA_MOUNT[@]}" --set-secrets SEC_USER_AGENT="$SEC_SECRET:latest" --memory 1Gi --task-timeout 30m --max-retries 1
gcloud run jobs deploy data-processor "${COMMON[@]}" --image "$IMAGE_PREFIX/data-processor:$TAG" \
  "${DATA_MOUNT[@]}" --set-secrets DATABASE_URL="$DB_SECRET:latest" --set-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars EMBEDDER_URL="$EMBEDDER_URL",USE_GCP_AUTH=1 --memory 1Gi --task-timeout 60m --max-retries 1

# MS3 trade-matcher API: public, 2 vCPU / 4 GiB (the merged 0.5B model is ~2 GB in RAM). It reads the production
# model pointer and the latest batch predictions written by the Vertex pipeline; until the pipeline has run once
# it serves the rule baseline. --cpu-boost speeds up the model load on cold start.
MODEL_BUCKET="${PROJECT_ID}-models"
gcloud run deploy trade-matcher-api "${COMMON[@]}" --image "$IMAGE_PREFIX/trade-matcher:$TAG" \
  --allow-unauthenticated --cpu 2 --memory 4Gi --min-instances 0 --max-instances 2 --concurrency 8 --cpu-boost --no-cpu-throttling \
  --timeout 60 --set-env-vars MODEL_URI="gs://$MODEL_BUCKET/trade-matcher/production.json",PREDICTIONS_URI="gs://$MODEL_BUCKET/trade-matcher/predictions/latest.txt",MATCHER_BACKEND=finetuned,IMAGE_TAG="$TAG" \
  --set-secrets SEC_USER_AGENT="$SEC_SECRET:latest"
TRADE_API_URL=$(gcloud run services describe trade-matcher-api "${DESCRIBE[@]}" --format 'value(status.url)')

# 300 s (the current production value, >= the 180 s floor): above the 120 s request deadline and 90 s generation limit, so streams end with
# the app's own done/error event instead of a platform cut. The llm service above uses the same bound.
gcloud run deploy frontend-app "${COMMON[@]}" --image "$IMAGE_PREFIX/frontend-app:$TAG" \
  --allow-unauthenticated --cpu 1 --memory 512Mi --min-instances 0 --max-instances 3 --timeout 300 \
  --set-secrets DATABASE_URL="$DB_SECRET:latest",SITE_AUTH_CONFIG="$SITE_AUTH_SECRET:latest" --set-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars EMBEDDER_URL="$EMBEDDER_URL",LLM_URL="$LLM_URL",TRADE_API_URL="$TRADE_API_URL",USE_GCP_AUTH=1,SITE_AUTH_REQUIRED=1
echo "Site: $(gcloud run services describe frontend-app "${DESCRIBE[@]}" --format 'value(status.url)')"
echo "Load data with ./4_run_pipeline.sh"
