#!/usr/bin/env bash
# Build every container with Cloud Build (no local Docker needed) and push to Artifact Registry.
# The builds are submitted at once and run in parallel; the llm image (Ollama + Gemma weights) is the slowest.
# Each service has a .gcloudignore so local .venv/, node_modules/ and tests/ are not uploaded.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
TAG="${TAG:-$(git rev-parse --short HEAD)}"  # tag images with the git commit, so each deploy maps to code
SERVICES=(${SERVICES_OVERRIDE:-data-collector data-processor model-deploy llm frontend-app trade-matcher})

ids=()
for service in "${SERVICES[@]}"; do
  id=$(gcloud builds submit "../$service" --project "$PROJECT_ID" --tag "$IMAGE_PREFIX/$service:$TAG" --timeout=40m --async --format='value(id)' \
    --gcs-source-staging-dir "gs://${PROJECT_ID}_cloudbuild/source")  # explicit, so a non-owner deployer can stage source
  echo "== submitted $service:$TAG  build $id"
  ids+=("$id")
done

# Wait for all of them, reporting each once as it finishes; fail if any build did not succeed.
failed=0; finished=()
while [ "${#finished[@]}" -lt "${#ids[@]}" ]; do
  for i in "${!ids[@]}"; do
    [[ " ${finished[*]:-} " == *" $i "* ]] && continue
    status=$(gcloud builds describe "${ids[$i]}" --project "$PROJECT_ID" --format='value(status)' 2>/dev/null) || status=""  # a transient API error is not a failed build
    case "$status" in
      QUEUED|WORKING|PENDING|STATUS_UNKNOWN|"") ;;
      SUCCESS) echo "== ${SERVICES[$i]}: SUCCESS"; finished+=("$i") ;;
      *) echo "!! ${SERVICES[$i]} build ${ids[$i]}: $status"; failed=1; finished+=("$i") ;;
    esac
  done
  [ "${#finished[@]}" -lt "${#ids[@]}" ] && sleep 20
done
[ "$failed" -eq 0 ] || { echo "Some builds failed; see: gcloud builds list --project $PROJECT_ID --limit 5"; exit 1; }
echo "Images pushed with tag $TAG. Next: TAG=$TAG ./3_deploy.sh"
