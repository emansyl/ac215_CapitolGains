#!/usr/bin/env bash
# Deploy one build to the GKE cluster: the images 2_build_images.sh pushed under $TAG.
#   TAG=abc1234 ./9_deploy_gke.sh
# Renders the base manifests in k8s/ with this project's values, applies them, waits for every rollout, then runs the
# same read-only smoke test as the Cloud Run deploy. If a rollout or the smoke test fails, every Deployment is
# rolled back to its previous ReplicaSet and the script exits non-zero.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
TAG="${TAG:?Set TAG to the image tag printed by 2_build_images.sh}"
DEPLOYMENTS=(model-deploy llm trade-matcher frontend-app)
MODEL_BUCKET="${PROJECT_ID}-models"

gcloud container clusters get-credentials "$GKE_CLUSTER" --zone "$GKE_ZONE" --project "$PROJECT_ID"

overlay=$(mktemp -d)
trap 'rm -rf "$overlay"' EXIT
cp -r k8s "$overlay/base"
cat > "$overlay/kustomization.yaml" <<YAML
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [base]
images:
$(for s in "${DEPLOYMENTS[@]}"; do printf '  - {name: %s, newName: %s/%s, newTag: "%s"}\n' "$s" "$IMAGE_PREFIX" "$s" "$TAG"; done)
patches:
  - target: {kind: ServiceAccount, name: capitolgains}
    patch: |
      - {op: add, path: /metadata/annotations, value: {iam.gke.io/gcp-service-account: "$RUNTIME_SA"}}
  - target: {kind: Deployment, name: trade-matcher}
    patch: |
      - {op: replace, path: /spec/template/spec/containers/0/env/1/value, value: "gs://$MODEL_BUCKET/trade-matcher/production.json"}
      - {op: replace, path: /spec/template/spec/containers/0/env/2/value, value: "gs://$MODEL_BUCKET/trade-matcher/predictions/latest.txt"}
      - {op: replace, path: /spec/template/spec/containers/0/env/3/value, value: "$TAG"}
  - target: {kind: Deployment, name: frontend-app}
    patch: |
      - {op: replace, path: /spec/template/spec/initContainers/0/args/3, value: "$SQL_CONNECTION"}
YAML

rollback() {
  echo "::error::GKE deploy of $TAG failed; rolling every Deployment back to its previous version"
  for d in "${DEPLOYMENTS[@]}"; do kubectl -n "$K8S_NAMESPACE" rollout undo "deployment/$d" || true; done
  exit 1
}

kubectl apply -k "$overlay"
for d in "${DEPLOYMENTS[@]}"; do
  kubectl -n "$K8S_NAMESPACE" rollout status "deployment/$d" --timeout 15m || rollback
done
kubectl -n "$K8S_NAMESPACE" get pods -o wide

ip=""
for _ in $(seq 1 60); do  # a new LoadBalancer takes 1-2 minutes to get its address
  ip=$(kubectl -n "$K8S_NAMESPACE" get service frontend-app -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
  [[ -n $ip ]] && break
  sleep "${LB_POLL_SECONDS:-5}"
done
[[ -n $ip ]] || { echo "::error::frontend-app LoadBalancer has no external IP"; exit 1; }
echo "GKE site: http://$ip"
[[ -n ${GITHUB_OUTPUT:-} ]] && echo "site=http://$ip" >> "$GITHUB_OUTPUT"
# A pod can pass its own readiness probe a few seconds before the frontend's view of it does (endpoints and
# kube-proxy rules catch up), and each frontend pod caches /api/health for 15 s, so one "ok" can sit next to a
# stale "degraded" in the other pod. Wait (up to HEALTH_WAIT_SECONDS) for 4 consecutive "ok" answers 10 s apart:
# that spans more than the cache lifetime, so every pod is then reporting fresh, healthy upstreams.
streak=0
for _ in $(seq 1 $(( ${HEALTH_WAIT_SECONDS:-300} / 10 ))); do
  if curl -fsS --max-time 10 "http://$ip/api/health" | grep -q '"status":"ok"'; then streak=$((streak + 1)); else streak=0; fi
  (( streak >= 4 )) && break
  sleep 10
done
bash "${SMOKE_SCRIPT:-../frontend-app/scripts/live-smoke.sh}" "http://$ip" || rollback
