#!/usr/bin/env bash
# One-time project setup. Needs a GCP project with billing linked (free tier still requires a billing account).
# Creates: APIs, Artifact Registry repo, data bucket, Cloud SQL instance, runtime service account, and the two secrets.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
gcloud config set project "$PROJECT_ID"

gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com sqladmin.googleapis.com

gcloud artifacts repositories create "$REPO" --repository-format=docker --location="$REGION" 2>/dev/null || echo "repo exists"
gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access 2>/dev/null || echo "bucket exists"

# One service account for everything, with only the roles it needs. No JSON key is ever created:
# Cloud Run gives the container short-lived tokens for this account through the metadata server.
gcloud iam service-accounts create capitolgains-runtime --display-name="CapitolGains runtime" 2>/dev/null || echo "service account exists"
# Cloud Build runs builds as the Compute Engine default account in projects created after mid-2024, which starts
# with no roles. builds.builder bundles what a build needs: write logs, upload to the build bucket, push images.
COMPUTE_SA="$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$COMPUTE_SA" --role=roles/cloudbuild.builds.builder --condition=None >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$RUNTIME_SA" --role=roles/storage.objectUser
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor --condition=None
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/run.invoker --condition=None
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/cloudsql.client --condition=None

# Database: Cloud SQL for PostgreSQL with the pgvector extension (the app runs CREATE EXTENSION itself).
# No authorized networks are added, so the only way in is the Cloud SQL connector, which requires both the
# cloudsql.client IAM role and the password. Takes ~5-10 minutes the first time.
gcloud sql instances describe "$SQL_INSTANCE" >/dev/null 2>&1 || gcloud sql instances create "$SQL_INSTANCE" \
  --database-version=POSTGRES_17 --edition=ENTERPRISE --tier="$SQL_TIER" --region="$REGION" \
  --storage-size=10GB --storage-auto-increase --availability-type=zonal --backup-start-time=07:00
gcloud sql databases describe "$DB_NAME" --instance="$SQL_INSTANCE" >/dev/null 2>&1 || gcloud sql databases create "$DB_NAME" --instance="$SQL_INSTANCE"

# Secrets are never committed or printed. Replication is pinned to the region: the Harvard org policy
# (constraints/gcp.resourceLocations) rejects the default "automatic" (global) replication.
# The database password is generated here, set on the Cloud SQL user, and stored only inside the DATABASE_URL
# secret (socket form, which both psycopg and node-postgres accept). The user and the secret are checked
# separately, so re-running after the instance was deleted (teardown keeps the secrets) recreates the user
# and writes a new secret version instead of leaving a stale password behind.
if ! gcloud sql users describe "$DB_USER" --instance="$SQL_INSTANCE" >/dev/null 2>&1; then
  password=$(openssl rand -hex 24)
  gcloud sql users create "$DB_USER" --instance="$SQL_INSTANCE" --password="$password"
  url=$(printf 'postgresql://%s:%s@/%s?host=/cloudsql/%s' "$DB_USER" "$password" "$DB_NAME" "$SQL_CONNECTION")
  if gcloud secrets describe "$DB_SECRET" >/dev/null 2>&1; then
    printf '%s' "$url" | gcloud secrets versions add "$DB_SECRET" --data-file=-
  else
    printf '%s' "$url" | gcloud secrets create "$DB_SECRET" --replication-policy=user-managed --locations="$REGION" --data-file=-
  fi
  unset password url
elif ! gcloud secrets describe "$DB_SECRET" >/dev/null 2>&1; then
  password=$(openssl rand -hex 24)
  gcloud sql users set-password "$DB_USER" --instance="$SQL_INSTANCE" --password="$password"
  printf 'postgresql://%s:%s@/%s?host=/cloudsql/%s' "$DB_USER" "$password" "$DB_NAME" "$SQL_CONNECTION" \
    | gcloud secrets create "$DB_SECRET" --replication-policy=user-managed --locations="$REGION" --data-file=-
  unset password
fi
# The SEC contact string is typed in (or piped) so it never lands in shell history or the repo.
gcloud secrets describe "$SEC_SECRET" >/dev/null 2>&1 || {
  read -rp "SEC contact string (e.g. CapitolGains AC215 you@school.edu): " value
  printf '%s' "$value" | gcloud secrets create "$SEC_SECRET" --replication-policy=user-managed --locations="$REGION" --data-file=-
}
echo "Setup done. Set the site password with: bash setup_site_auth.sh"
echo "Then build images with ./2_build_images.sh"
