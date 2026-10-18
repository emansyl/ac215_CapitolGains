#!/usr/bin/env bash
# Build every container with Cloud Build (no local Docker needed) and push to Artifact Registry.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
TAG="${TAG:-$(git rev-parse --short HEAD)}"  # tag images with the git commit, so each deploy maps to code

for service in data-collector data-processor model-deploy llm frontend-app; do
  echo "== building $service:$TAG"
  gcloud builds submit "../$service" --tag "$IMAGE_PREFIX/$service:$TAG" --timeout=40m
done
echo "Images pushed with tag $TAG. Next: TAG=$TAG ./3_deploy.sh"
