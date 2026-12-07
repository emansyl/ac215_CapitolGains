#!/usr/bin/env bash
# Delete the GKE cluster (stops all node charges; the LoadBalancer goes with it). Images, Cloud SQL, buckets and the
# Cloud Run deployment are untouched. Recreate with ./8_setup_gke.sh, then redeploy with ./9_deploy_gke.sh.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
gcloud container clusters delete "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID" --quiet
