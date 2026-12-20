#!/usr/bin/env bash
# Runs 9_deploy_gke.sh against fake gcloud/kubectl that record every call. The fake kubectl renders `apply -k` with
# the real `kubectl kustomize`, so the checks below run on the exact manifests a deploy would send to the cluster.
#   1. happy path: images pinned to the tag, project values filled in, every container has requests + probes
#   2. a failed rollout rolls every Deployment back and exits non-zero
#   3. a failed smoke test does the same
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
REAL_KUBECTL=$(command -v kubectl) || { echo "kubectl not installed"; exit 1; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"
export FAKE_LOG="$WORK/calls.log" RENDERED="$WORK/rendered.yaml" REAL_KUBECTL
export SITE_AUTH_CONFIG="$(printf '%s' 'ci-only-long-password' | node "$HERE/../frontend-app/scripts/site-auth-config.cjs" create)"
cat > "$WORK/bin/gcloud" <<'FAKE'
#!/usr/bin/env bash
echo "gcloud $*" >> "$FAKE_LOG"
FAKE
cat > "$WORK/bin/kubectl" <<'FAKE'
#!/usr/bin/env bash
echo "kubectl $*" >> "$FAKE_LOG"
case "$*" in
  "apply -k "*) "$REAL_KUBECTL" kustomize "$3" > "$RENDERED" ;;
  *"rollout status deployment/${FAKE_FAIL_ROLLOUT:-none}"*) exit 1 ;;
  *"jsonpath={.status.loadBalancer.ingress[0].ip}"*) echo 34.1.2.3 ;;
  *"port-forward --address 127.0.0.1 service/frontend-app :80") echo 'Forwarding from 127.0.0.1:18080 -> 3000' ;;
  *"port-forward"*) echo 'error: Service frontend-app only exposes service port 80' >&2; exit 1 ;;
esac
FAKE
printf '#!/usr/bin/env bash\necho "smoke $1" >> "$FAKE_LOG"; exit "${FAKE_SMOKE_EXIT:-0}"\n' > "$WORK/smoke.sh"
chmod +x "$WORK/bin/"* "$WORK/smoke.sh"
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
deploy() { : > "$FAKE_LOG"; PATH="$WORK/bin:$PATH" TAG=abc1234 SMOKE_SCRIPT="$WORK/smoke.sh" LB_POLL_SECONDS=0 FORWARD_POLL_SECONDS=0 HEALTH_WAIT_SECONDS=0 \
  bash "$HERE/9_deploy_gke.sh" > "$WORK/out.log" 2>&1; }

source "$HERE/config.sh"
deploy; status=$?
check "happy path exits 0" '[[ $status == 0 ]]'
check "credentials for the configured cluster and zone" "grep -q 'get-credentials $GKE_CLUSTER --zone $GKE_ZONE --project $PROJECT_ID' '$FAKE_LOG'"
for d in model-deploy llm trade-matcher frontend-app; do
  check "image $d pinned to the tag" "grep -q 'image: $IMAGE_PREFIX/$d:abc1234' '$RENDERED'"
  check "waits for the $d rollout" "grep -q 'rollout status deployment/$d' '$FAKE_LOG'"
done
check "no unrendered placeholders" "! grep -qE 'CLOUD_SQL_CONNECTION|image: (model-deploy|llm|trade-matcher|frontend-app)$' '$RENDERED'"
check "Workload Identity annotation" "grep -q 'iam.gke.io/gcp-service-account: $RUNTIME_SA' '$RENDERED'"
check "Cloud SQL proxy points at the instance" "grep -q -- '- $SQL_CONNECTION' '$RENDERED'"
check "trade-matcher reads the production model pointer" "grep -q 'gs://$PROJECT_ID-models/trade-matcher/production.json' '$RENDERED'"
check "everything in the capitolgains namespace" "[[ \$(grep -c 'namespace: capitolgains' '$RENDERED') -ge 9 ]]"
check "every container sets resource requests" "[[ \$(grep -c 'requests:' '$RENDERED') -ge 5 ]]"
check "every app container has a readiness probe" "[[ \$(grep -c 'readinessProbe:' '$RENDERED') -eq 4 ]]"
check "smoke test forwards service port 80 over the encrypted Kubernetes connection" "grep -q 'port-forward --address 127.0.0.1 service/frontend-app :80' '$FAKE_LOG' && grep -q 'smoke http://127.0.0.1:18080' '$FAKE_LOG'"
check "frontend requires the separate site auth secret" "grep -q 'name: SITE_AUTH_REQUIRED' '$RENDERED' && grep -q 'name: capitolgains-site-auth' '$RENDERED'"
check "no rollback on success" "! grep -q 'rollout undo' '$FAKE_LOG'"

FAKE_FAIL_ROLLOUT=llm deploy && status=0 || status=$?
check "failed rollout exits non-zero" '[[ $status != 0 ]]'
check "failed rollout undoes all four Deployments" "[[ \$(grep -c 'rollout undo' '$FAKE_LOG') -eq 4 ]]"
check "failed rollout skips the smoke test" "! grep -q '^smoke' '$FAKE_LOG'"

FAKE_SMOKE_EXIT=1 deploy && status=0 || status=$?
check "failed smoke test exits non-zero" '[[ $status != 0 ]]'
check "failed smoke test undoes all four Deployments" "[[ \$(grep -c 'rollout undo' '$FAKE_LOG') -eq 4 ]]"
exit $fail
