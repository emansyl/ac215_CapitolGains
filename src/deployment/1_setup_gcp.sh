#!/usr/bin/env bash
# One-time project setup. Needs a GCP project with billing linked (free tier still requires a billing account).
# Creates: APIs, Artifact Registry repo, data bucket, runtime service account, and the two secrets.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
gcloud config set project "$PROJECT_ID"

gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com

gcloud artifacts repositories create "$REPO" --repository-format=docker --location="$REGION" 2>/dev/null || echo "repo exists"
gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access 2>/dev/null || echo "bucket exists"

# One service account for everything, with only the roles it needs. No JSON key is ever created:
# Cloud Run gives the container short-lived tokens for this account through the metadata server.
gcloud iam service-accounts create capitolgains-runtime --display-name="CapitolGains runtime" 2>/dev/null || echo "service account exists"
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$RUNTIME_SA" --role=roles/storage.objectAdmin
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor --condition=None
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/run.invoker --condition=None

# Secrets: values are typed in (or piped), never committed. DATABASE_URL comes from Neon/Supabase/Cloud SQL (see README).
for secret in "$DB_SECRET" "$SEC_SECRET"; do
  gcloud secrets describe "$secret" >/dev/null 2>&1 || {
    read -rsp "Value for secret $secret: " value; echo
    printf '%s' "$value" | gcloud secrets create "$secret" --data-file=-
  }
done
echo "Setup done. Next: ./2_build_images.sh"
