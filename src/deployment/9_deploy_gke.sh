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
forward_pid=""
cleanup() { [[ -z $forward_pid ]] || kill "$forward_pid" 2>/dev/null || true; rm -rf "$overlay"; }
trap cleanup EXIT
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

source site_auth.sh
load_site_auth
chmod 700 "$overlay"
printf '%s' "$SITE_AUTH_CONFIG" > "$overlay/site-auth.json"
kubectl -n "$K8S_NAMESPACE" create secret generic capitolgains-site-auth \
  --from-file=SITE_AUTH_CONFIG="$overlay/site-auth.json" --dry-run=client -o yaml | kubectl apply -f -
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
# The current public GKE LoadBalancer is HTTP. Keep auth off that connection: kubectl carries this local
# port-forward over the authenticated Kubernetes API's TLS connection, terminating at pod loopback.
# A Service forward names its service port (80); kubectl resolves targetPort 3000 on the selected pod.
kubectl -n "$K8S_NAMESPACE" port-forward --address 127.0.0.1 service/frontend-app :80 > "$overlay/forward.log" 2>&1 &
forward_pid=$!
port=""
for _ in $(seq 1 60); do
  port=$(sed -nE 's/.*127\.0\.0\.1:([0-9]+) ->.*/\1/p' "$overlay/forward.log" | head -1)
  [[ -n $port ]] && break
  sleep "${FORWARD_POLL_SECONDS:-1}"
done
[[ -n $port ]] || { cat "$overlay/forward.log" >&2; rollback; }
smoke_url="http://127.0.0.1:$port"
site_auth_token
# A pod can pass its own readiness probe a few seconds before the frontend's view of it does (endpoints and
# kube-proxy rules catch up), and each frontend pod caches /api/health for 15 s, so one "ok" can sit next to a
# stale "degraded" value. Wait for 4 consecutive "ok" answers through the port-forward, spanning its cache lifetime.
streak=0
for _ in $(seq 1 $(( ${HEALTH_WAIT_SECONDS:-300} / 10 ))); do
  if curl -fsS --max-time 10 -H "Authorization: Bearer $SITE_AUTH_TOKEN" "$smoke_url/api/health" | grep -q '"status":"ok"'; then streak=$((streak + 1)); else streak=0; fi
  (( streak >= 4 )) && break
  sleep 10
done
bash "${SMOKE_SCRIPT:-../frontend-app/scripts/live-smoke.sh}" "$smoke_url" || rollback
