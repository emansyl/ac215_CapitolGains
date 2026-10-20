#!/usr/bin/env bash
# Deploy the pipeline to Cloud Run. Everything scales to zero, so idle cost is ~$0 apart from Cloud SQL.
# The database is attached to frontend-app and data-processor as a Unix socket under /cloudsql/ (Cloud SQL connector).
#   model-deploy, llm   private services (only our service account can call them)
#   frontend-app        public service (the website)
#   data-collector, data-processor   Cloud Run Jobs, run on demand (./4_run_pipeline.sh)
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
TAG="${TAG:?Set TAG to the image tag printed by 2_build_images.sh}"
COMMON=(--region "$REGION" --service-account "$RUNTIME_SA")

gcloud run deploy model-deploy "${COMMON[@]}" --image "$IMAGE_PREFIX/model-deploy:$TAG" \
  --no-allow-unauthenticated --cpu 1 --memory 2Gi --min-instances 0 --max-instances 2
EMBEDDER_URL=$(gcloud run services describe model-deploy --region "$REGION" --format 'value(status.url)')

gcloud run deploy llm "${COMMON[@]}" --image "$IMAGE_PREFIX/llm:$TAG" \
  --no-allow-unauthenticated --cpu 4 --memory 4Gi --min-instances 0 --max-instances 2 --concurrency 4
LLM_URL=$(gcloud run services describe llm --region "$REGION" --format 'value(status.url)')

# Jobs read/write the bucket as if it were the local ./data folder (Cloud Storage volume mount).
DATA_MOUNT=(--add-volume name=data,type=cloud-storage,bucket="$BUCKET" --add-volume-mount volume=data,mount-path=/app/data)
gcloud run jobs deploy data-collector "${COMMON[@]}" --image "$IMAGE_PREFIX/data-collector:$TAG" \
  "${DATA_MOUNT[@]}" --set-secrets SEC_USER_AGENT="$SEC_SECRET:latest" --memory 1Gi --task-timeout 30m --max-retries 1
gcloud run jobs deploy data-processor "${COMMON[@]}" --image "$IMAGE_PREFIX/data-processor:$TAG" \
  "${DATA_MOUNT[@]}" --set-secrets DATABASE_URL="$DB_SECRET:latest" --set-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars EMBEDDER_URL="$EMBEDDER_URL",USE_GCP_AUTH=1 --memory 1Gi --task-timeout 60m --max-retries 1

gcloud run deploy frontend-app "${COMMON[@]}" --image "$IMAGE_PREFIX/frontend-app:$TAG" \
  --allow-unauthenticated --cpu 1 --memory 512Mi --min-instances 0 --max-instances 3 \
  --set-secrets DATABASE_URL="$DB_SECRET:latest" --set-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars EMBEDDER_URL="$EMBEDDER_URL",LLM_URL="$LLM_URL",USE_GCP_AUTH=1
echo "Site: $(gcloud run services describe frontend-app --region "$REGION" --format 'value(status.url)')"
echo "Load data with ./4_run_pipeline.sh"
