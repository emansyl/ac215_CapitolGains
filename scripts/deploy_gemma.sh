#!/usr/bin/env bash
# Build the Gemma image with Cloud Build and deploy it to Cloud Run as a private service
# (callers need an identity token; see services/gemma/README.md). Safe to rerun to redeploy.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=${GCP_PROJECT:-$(gcloud config get-value project 2>/dev/null)}
REGION=${GCP_REGION:-us-central1}
REPO=capitolgains
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPO/gemma:$(date +%Y%m%d-%H%M%S)"

echo "Deploying Gemma to project $PROJECT ($REGION)"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com --project "$PROJECT"

gcloud artifacts repositories describe "$REPO" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud artifacts repositories create "$REPO" --repository-format docker --location "$REGION" --project "$PROJECT"

# Cloud Build builds on linux/amd64, which is what Cloud Run runs (a local Mac build would be arm64).
gcloud builds submit services/gemma --tag "$IMAGE" --project "$PROJECT"

# --cpu must match NUM_THREAD in services/gemma/Dockerfile. Scales to zero when idle.
gcloud run deploy gemma \
  --image "$IMAGE" --region "$REGION" --project "$PROJECT" \
  --cpu 4 --memory 4Gi --concurrency 4 --min-instances 0 --max-instances 2 \
  --timeout 300 --port 8080 --cpu-boost --no-allow-unauthenticated

gcloud run services describe gemma --region "$REGION" --project "$PROJECT" --format 'value(status.url)'
