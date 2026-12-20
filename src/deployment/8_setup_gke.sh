#!/usr/bin/env bash
# One-time: create the GKE cluster the app runs on (MS5) and connect it to what already exists (images, Cloud SQL,
# model bucket, secrets). After this, ./9_deploy_gke.sh deploys a build, and every merge to main does the same.
#
# Cluster: GKE Standard, one zone, 2 x e2-standard-4 spot nodes, autoscaling 2-3.
#   - The free tier pays the cluster management fee for one zonal cluster, so the cost is the nodes:
#     spot e2-standard-4 is ~$0.04/h each, about $2-3/day for two.
#   - Spot nodes can be reclaimed with 30 s notice. Deployments reschedule on their own; for a live demo,
#     add an on-demand pool first:  ON_DEMAND=1 ./8_setup_gke.sh   (~$0.13/h per node)
#   - The pods request ~5.4 vCPU in total (the LLM alone needs 3-4), which is why the nodes have 4 vCPU each.
#
# Delete everything with ./teardown_gke.sh.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')
NODE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
DEPLOY_SA="capitolgains-deployer@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud services enable container.googleapis.com --project "$PROJECT_ID"

if ! gcloud container clusters describe "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud container clusters create "$GKE_CLUSTER" --project "$PROJECT_ID" --zone "$GKE_ZONE" \
    --release-channel regular --workload-pool "${PROJECT_ID}.svc.id.goog" \
    --machine-type e2-standard-4 --spot --num-nodes 2 --enable-autoscaling --min-nodes 2 --max-nodes 3 \
    --disk-type pd-balanced --disk-size 50 --service-account "$NODE_SA" \
    --workload-metadata GKE_METADATA --enable-ip-alias
fi
if [[ ${ON_DEMAND:-0} == 1 ]] && ! gcloud container node-pools describe on-demand --cluster "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud container node-pools create on-demand --cluster "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID" \
    --machine-type e2-standard-4 --num-nodes 2 --service-account "$NODE_SA" --workload-metadata GKE_METADATA
fi
gcloud container clusters get-credentials "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID"

# Nodes pull images from Artifact Registry and write logs/metrics as the node service account.
for role in roles/artifactregistry.reader roles/logging.logWriter roles/monitoring.metricWriter; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$NODE_SA" --role "$role" --condition None >/dev/null
done
# Workload Identity: the capitolgains Kubernetes service account acts as the runtime GCP service account, which
# already has Cloud SQL client, Secret Manager and model-bucket access from 1_setup_gcp.sh and 6_setup_ml.sh.
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" --project "$PROJECT_ID" --role roles/iam.workloadIdentityUser \
  --member "serviceAccount:${PROJECT_ID}.svc.id.goog[${K8S_NAMESPACE}/capitolgains]" >/dev/null
# GitHub Actions deploys to the cluster on merge to main (deploy.yml), as the existing deploy service account.
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$DEPLOY_SA" --role roles/container.developer --condition None >/dev/null

# The two secrets the pods need, copied from Secret Manager into a Kubernetes Secret. Re-run to pick up a rotation.
kubectl create namespace "$K8S_NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
kubectl -n "$K8S_NAMESPACE" create secret generic capitolgains-secrets \
  --from-literal DATABASE_URL="$(gcloud secrets versions access latest --secret "$DB_SECRET" --project "$PROJECT_ID")" \
  --from-literal SEC_USER_AGENT="$(gcloud secrets versions access latest --secret "$SEC_SECRET" --project "$PROJECT_ID")" \
  --dry-run=client -o yaml | kubectl apply -f -

# Separate auth secret; rerun the deployment after password rotation so all replicas receive the new config.
source site_auth.sh
load_site_auth
auth_file=$(mktemp)
trap 'rm -f "$auth_file"' EXIT
chmod 600 "$auth_file"
printf '%s' "$SITE_AUTH_CONFIG" > "$auth_file"
kubectl -n "$K8S_NAMESPACE" create secret generic capitolgains-site-auth \
  --from-file=SITE_AUTH_CONFIG="$auth_file" --dry-run=client -o yaml | kubectl apply -f -

echo
echo "Cluster ready. Deploy a build:  TAG=<image tag> ./9_deploy_gke.sh"
echo "To deploy on every merge to main, set the repo variable GKE_CLUSTER=$GKE_CLUSTER (and GKE_ZONE=$GKE_ZONE)."
