#!/usr/bin/env bash
# One-time: let GitHub Actions deploy without a service account key (Workload Identity Federation).
# Creates a deploy service account with only the roles the deploy workflow uses, an identity pool + provider
# trusting this GitHub repo, and prints (or sets with gh) the two repo secrets .github/workflows/deploy.yml needs.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
GITHUB_REPO="${GITHUB_REPO:-emansyl/ac215_CapitolGains}"   # owner/name of the repo allowed to deploy
POOL="github"; PROVIDER="github"
DEPLOY_SA="capitolgains-deployer@${PROJECT_ID}.iam.gserviceaccount.com"
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')
COMPUTE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"   # Cloud Build runs builds as this account

gcloud config set project "$PROJECT_ID"
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com

# Deploy identity. Least privilege: deploy Cloud Run, submit Cloud Build jobs, read the data bucket for the
# snapshot ID, and "act as" the two service accounts the deployed services and the builds run as.
gcloud iam service-accounts create capitolgains-deployer --display-name="CapitolGains GitHub deployer" 2>/dev/null || echo "deploy SA exists"
for role in roles/run.admin roles/cloudbuild.builds.editor roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOY_SA" --role="$role" --condition=None >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$COMPUTE_SA" --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$DEPLOY_SA" --role=roles/storage.objectViewer >/dev/null
# `gcloud run deploy` checks that the deployer can read the image it is deploying.
gcloud artifacts repositories add-iam-policy-binding "$REPO" --location="$REGION" --member="serviceAccount:$DEPLOY_SA" --role=roles/artifactregistry.reader >/dev/null
# `gcloud builds submit` uploads the source to this bucket.
gcloud storage buckets create "gs://${PROJECT_ID}_cloudbuild" --location="$REGION" --uniform-bucket-level-access 2>/dev/null || true
for role in roles/storage.objectAdmin roles/storage.legacyBucketReader; do  # objects + buckets.get, which `builds submit` needs
  gcloud storage buckets add-iam-policy-binding "gs://${PROJECT_ID}_cloudbuild" --member="serviceAccount:$DEPLOY_SA" --role="$role" >/dev/null
done

# Trust GitHub's OIDC tokens, but only ones issued for this repository.
gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions" 2>/dev/null || echo "pool exists"
gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
  --display-name="GitHub" --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository == '${GITHUB_REPO}'" 2>/dev/null || echo "provider exists"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${GITHUB_REPO}" >/dev/null

PROVIDER_NAME="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}"
echo
echo "GitHub repo settings for ${GITHUB_REPO} (Settings -> Secrets and variables -> Actions):"
echo "  secret   GCP_WORKLOAD_IDENTITY_PROVIDER = ${PROVIDER_NAME}"
echo "  secret   GCP_DEPLOY_SERVICE_ACCOUNT     = ${DEPLOY_SA}"
echo "  variable GCP_PROJECT_ID                 = ${PROJECT_ID}"
echo "  variable GCP_REGION                     = ${REGION}"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh secret set GCP_WORKLOAD_IDENTITY_PROVIDER --repo "$GITHUB_REPO" --body "$PROVIDER_NAME"
  gh secret set GCP_DEPLOY_SERVICE_ACCOUNT --repo "$GITHUB_REPO" --body "$DEPLOY_SA"
  gh variable set GCP_PROJECT_ID --repo "$GITHUB_REPO" --body "$PROJECT_ID"
  gh variable set GCP_REGION --repo "$GITHUB_REPO" --body "$REGION"
  echo "Set with gh. Also create a 'production' environment in the repo (Settings -> Environments) and add a required reviewer."
fi
