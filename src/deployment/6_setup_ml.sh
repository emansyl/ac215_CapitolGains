#!/usr/bin/env bash
# MS3 one-time setup, run once by a project Owner after 1_setup_gcp.sh and 5_setup_github_wif.sh:
#   - Vertex AI API + a models bucket (adapters, pipeline runs, production.json pointer, predictions)
#   - roles for the runtime SA (runs Vertex jobs/pipelines and the trade-matcher API) and the GitHub deployer SA
#     (submits Vertex jobs/pipelines as the runtime SA)
#   - the W&B API key in Secret Manager (read from $WANDB_API_KEY or prompted; never stored in the repo)
#   - monitoring: log-based metrics for the trade-matcher API, an alert on 5xx errors, and a dashboard
# Safe to rerun: every create is skipped when the thing already exists.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
MODEL_BUCKET="${PROJECT_ID}-models"
DEPLOY_SA="capitolgains-deployer@${PROJECT_ID}.iam.gserviceaccount.com"
ALERT_EMAIL="${ALERT_EMAIL:-}"   # optional: email for the 5xx alert

gcloud config set project "$PROJECT_ID"
gcloud services enable aiplatform.googleapis.com logging.googleapis.com monitoring.googleapis.com

# Models bucket. Vertex staging/pipeline-root files live here too; they expire after 30 days.
gcloud storage buckets create "gs://$MODEL_BUCKET" --location="$REGION" --uniform-bucket-level-access 2>/dev/null || echo "bucket exists"
cat > /tmp/lifecycle.json <<'EOF'
{"rule": [{"action": {"type": "Delete"}, "condition": {"age": 30, "matchesPrefix": ["staging/", "pipeline-root/"]}}]}
EOF
gcloud storage buckets update "gs://$MODEL_BUCKET" --lifecycle-file=/tmp/lifecycle.json

# Runtime SA: runs pipeline steps / training jobs and the API. Needs to read+write both buckets, use Vertex AI,
# read the W&B secret (secretAccessor is already granted project-wide by 1_setup_gcp.sh).
for bucket in "$MODEL_BUCKET" "$BUCKET"; do
  gcloud storage buckets add-iam-policy-binding "gs://$bucket" --member="serviceAccount:$RUNTIME_SA" --role=roles/storage.objectAdmin >/dev/null
done
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" --role=roles/aiplatform.user --condition=None >/dev/null

# Deployer SA (GitHub Actions): submit Vertex jobs/pipelines (as the runtime SA, which it can already act as),
# find the latest dataset in the models bucket, and stage pipeline files.
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOY_SA" --role=roles/aiplatform.user --condition=None >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$MODEL_BUCKET" --member="serviceAccount:$DEPLOY_SA" --role=roles/storage.objectAdmin >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOY_SA" --role=roles/logging.viewer --condition=None >/dev/null

# Vertex AI pipelines run steps as the runtime SA via the Vertex service agent; let that agent use it.
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')
gcloud beta services identity create --service=aiplatform.googleapis.com >/dev/null 2>&1 || true
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-aiplatform.iam.gserviceaccount.com" --role=roles/iam.serviceAccountTokenCreator >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" --member="serviceAccount:$RUNTIME_SA" --role=roles/iam.serviceAccountUser >/dev/null
# Vertex AI's service agents pull the pipeline's container images from our Artifact Registry repo.
for agent in "service-${PROJECT_NUMBER}@gcp-sa-aiplatform.iam.gserviceaccount.com" "service-${PROJECT_NUMBER}@gcp-sa-aiplatform-cc.iam.gserviceaccount.com"; do
  gcloud artifacts repositories add-iam-policy-binding "$REPO" --location="$REGION" \
    --member="serviceAccount:$agent" --role=roles/artifactregistry.reader >/dev/null
done

# W&B key -> Secret Manager (the training container reads it with --wandb-secret).
# The org policy only allows us-central1, so the secret uses user-managed replication there (not "automatic").
# No key given and no terminal to ask in: skip (never store an empty secret) and print the command to run later.
if ! gcloud secrets describe wandb-api-key >/dev/null 2>&1; then
  key="${WANDB_API_KEY:-}"
  if [ -z "$key" ] && [ -t 0 ]; then read -rsp "W&B API key (https://wandb.ai/authorize): " key; echo; fi
  if [ -n "$key" ]; then
    printf '%s' "$key" | gcloud secrets create wandb-api-key --data-file=- --replication-policy=user-managed --locations="$REGION"
  else
    echo "skipped the W&B secret. Later, in a terminal: gcloud secrets create wandb-api-key --replication-policy=user-managed --locations=$REGION && read -rsp 'W&B key: ' k && printf '%s' \"\$k\" | gcloud secrets versions add wandb-api-key --data-file=-"
  fi
fi

# Monitoring (docs/MONITORING.md): log-based metrics over the API's structured request logs.
SVC='resource.type="cloud_run_revision" AND resource.labels.service_name="trade-matcher-api" AND jsonPayload.event="request"'
gcloud logging metrics create trade_matcher_requests --description="trade-matcher API requests" \
  --log-filter="$SVC" 2>/dev/null || echo "metric trade_matcher_requests exists"
gcloud logging metrics create trade_matcher_unsure --description="/match answers flagged unsure (drift signal)" \
  --log-filter="$SVC AND jsonPayload.endpoint=\"/match\" AND jsonPayload.unsure=true" 2>/dev/null || echo "metric trade_matcher_unsure exists"
gcloud logging metrics create trade_matcher_errors --description="trade-matcher API 5xx responses" \
  --log-filter="$SVC AND jsonPayload.status>=500" 2>/dev/null || echo "metric trade_matcher_errors exists"

if ! gcloud monitoring dashboards list --format='value(displayName)' | grep -qx "CapitolGains trade-matcher"; then
  gcloud monitoring dashboards create --config-from-file=../trade-matcher/monitoring/dashboard.json
fi
if [ -n "$ALERT_EMAIL" ] && ! gcloud alpha monitoring policies list --format='value(displayName)' | grep -qx "trade-matcher 5xx"; then
  channel=$(gcloud beta monitoring channels create --display-name="CapitolGains team" --type=email \
    --channel-labels=email_address="$ALERT_EMAIL" --format='value(name)')
  sed "s#CHANNEL#$channel#" ../trade-matcher/monitoring/alert_5xx.json > /tmp/alert.json
  gcloud alpha monitoring policies create --policy-from-file=/tmp/alert.json
fi
echo "ML setup done. Models bucket: gs://$MODEL_BUCKET"
