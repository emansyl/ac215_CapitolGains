#!/usr/bin/env bash
# Selective release of the React frontend + member API (trade-matcher), without rebuilding llm/model-deploy
# or touching data jobs. Downtime during the switchover is acceptable; wrong data or broken streams are not.
#
#   ./7_deploy_frontend_upgrade.sh inventory           read-only: record current revisions/images/timeouts
#   TAG=<sha> ./7_deploy_frontend_upgrade.sh release   build 2 images, deploy API, gate on /members, deploy frontend
#   ./7_deploy_frontend_upgrade.sh rollback            route 100% traffic back to the recorded revisions
#
# Every gcloud call names --project and --region explicitly. Existing env vars, secrets, Cloud SQL attachment
# and service accounts are preserved. The frontend also updates its required site-auth secret reference/flag.
# State lives in $RELEASE_DIR (default ./releases), one file per release, never containing env values.
# Do not run while .github/workflows/deploy.yml is running: pick ONE release owner.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
P=(--project "$PROJECT_ID" --region "$REGION")
RELEASE_DIR="${RELEASE_DIR:-./releases}"
STATE="$RELEASE_DIR/previous.env"
CURL=(curl -sS --connect-timeout 8 --max-time 25)
mkdir -p "$RELEASE_DIR"

field() { gcloud run services describe "$1" "${P[@]}" --format "value($2)"; }

inventory() {
  {
    echo "# Recorded $(date -u +%Y-%m-%dT%H:%M:%SZ) for project $PROJECT_ID / $REGION. No env values."
    for svc in frontend-app trade-matcher-api llm; do
      key=$(echo "$svc" | tr 'a-z-' 'A-Z_')
      echo "${key}_REVISION=$(field "$svc" status.latestReadyRevisionName)"
      echo "${key}_TRAFFIC='$(field "$svc" 'status.traffic[].revisionName,status.traffic[].percent' | tr '\n' ' ')'"
      echo "${key}_IMAGE=$(field "$svc" 'spec.template.spec.containers[0].image')"
      echo "${key}_TIMEOUT=$(field "$svc" spec.template.spec.timeoutSeconds)"
    done
    echo "FRONTEND_URL=$(field frontend-app status.url)"
    echo "TRADE_API_URL=$(field trade-matcher-api status.url)"
  } > "$STATE.tmp"
  # A failed describe (auth, wrong account, missing service) leaves empty values: never let that overwrite state.
  if grep -qE '^(FRONTEND_APP|TRADE_MATCHER_API|LLM)_REVISION=$' "$STATE.tmp"; then
    rm -f "$STATE.tmp"; echo "!! Inventory incomplete (check gcloud account/permissions); $STATE left unchanged."; exit 1
  fi
  mv "$STATE.tmp" "$STATE"
  cat "$STATE"
}

# Bounded readiness: the API must report a loaded, non-null prediction snapshot through /members.
wait_for_members() {
  local url=$1
  for i in $(seq 1 30); do
    body=$("${CURL[@]}" "$url/members?limit=1" || true)
    if echo "$body" | grep -q '"snapshot_version":"sha256:'; then echo "members ready: ${body:0:160}"; return 0; fi
    echo "waiting for prediction snapshot ($i/30)"; sleep 10
  done
  echo "!! /members never returned a loaded snapshot"; return 1
}

check_frontend() {
  local url=$1 fail=0
  local -a CURL=("${CURL[@]}")
  [[ -z ${SITE_AUTH_TOKEN:-} ]] || CURL+=(-H "Authorization: Bearer $SITE_AUTH_TOKEN")
  t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected $2 got $3"; fail=1; fi; }
  code() { "${CURL[@]}" -o /dev/null -w '%{http_code}' "$@"; }
  t "/health" 200 "$(code "$url/health")"
  t "/members html" 200 "$(code -H 'Accept: text/html' "$url/members")"
  t "/companies/NVDA html" 200 "$(code -H 'Accept: text/html' "$url/companies/NVDA")"
  t "/api/unknown 404" 404 "$(code "$url/api/unknown")"
  t "/api/report/NVDA" 200 "$(code "$url/api/report/NVDA")"
  t "/api/members" 200 "$(code "$url/api/members?limit=1")"
  t "/api/trades/NVDA" 200 "$(code "$url/api/trades/NVDA?limit=1")"
  t "/api/config demo off" '{"demo_data":false}' "$("${CURL[@]}" "$url/api/config")"
  return $fail
}

release() {
  : "${TAG:?Set TAG to the tested integration commit (git rev-parse --short HEAD)}"
  [ -s "$STATE" ] || { echo "Run inventory first so rollback has revisions."; exit 1; }
  source site_auth.sh
  load_site_auth
  SERVICES_OVERRIDE='frontend-app trade-matcher' TAG="$TAG" ./2_build_images.sh

  gcloud run deploy trade-matcher-api "${P[@]}" --image "$IMAGE_PREFIX/trade-matcher:$TAG" --update-env-vars IMAGE_TAG="$TAG"
  api=$(field trade-matcher-api status.url)
  wait_for_members "$api"
  "${CURL[@]}" -o /dev/null -w 'legacy /trades/NVDA %{http_code}\n' "$api/trades/NVDA?limit=1"

  # Timeouts only ever rise to 180 s (never lowered). llm gets no new image and no model change.
  llm_timeout=$(field llm spec.template.spec.timeoutSeconds); fe_timeout=$(field frontend-app spec.template.spec.timeoutSeconds)
  if [ "${llm_timeout:-0}" -lt 180 ]; then gcloud run services update llm "${P[@]}" --timeout 180; fi
  gcloud run deploy frontend-app "${P[@]}" --image "$IMAGE_PREFIX/frontend-app:$TAG" --timeout "$(( ${fe_timeout:-0} < 180 ? 180 : fe_timeout ))" \
    --update-secrets SITE_AUTH_CONFIG="$SITE_AUTH_SECRET:latest" --update-env-vars SITE_AUTH_REQUIRED=1
  site=$(field frontend-app status.url)
  {
    echo "TAG=$TAG"
    echo "NEW_TRADE_MATCHER_API_REVISION=$(field trade-matcher-api status.latestReadyRevisionName)"
    echo "NEW_FRONTEND_APP_REVISION=$(field frontend-app status.latestReadyRevisionName)"
    echo "RELEASED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$RELEASE_DIR/release-$TAG.env"
  cat "$RELEASE_DIR/release-$TAG.env"
  site_auth_token
  check_frontend "$site" || { echo "!! Frontend checks failed. Roll back: ./7_deploy_frontend_upgrade.sh rollback"; exit 1; }
  echo "Automated checks passed. Now run the live streaming/Stop checks in the rollout runbook."
}

rollback() {
  [ -s "$STATE" ] || { echo "No recorded state at $STATE"; exit 1; }
  # shellcheck disable=SC1090
  source "$STATE"
  # Frontend first (user-facing), then API. Restores 100% to the recorded ready revision; if traffic was split,
  # restore the recorded *_TRAFFIC map by hand instead.
  gcloud run services update-traffic frontend-app "${P[@]}" --to-revisions "$FRONTEND_APP_REVISION=100"
  gcloud run services update-traffic trade-matcher-api "${P[@]}" --to-revisions "$TRADE_MATCHER_API_REVISION=100"
  if [ -n "${LLM_TIMEOUT:-}" ] && [ "$LLM_TIMEOUT" -lt 180 ]; then gcloud run services update llm "${P[@]}" --timeout "$LLM_TIMEOUT"; fi
  "${CURL[@]}" -o /dev/null -w 'frontend /health %{http_code}\n' "$FRONTEND_URL/health"
  "${CURL[@]}" -o /dev/null -w 'frontend /api/report/NVDA %{http_code}\n' "$FRONTEND_URL/api/report/NVDA"
  "${CURL[@]}" -o /dev/null -w 'api /trades/NVDA %{http_code}\n' "$TRADE_API_URL/trades/NVDA?limit=1"
}

case "${1:-}" in
  inventory) inventory ;;
  release) release ;;
  rollback) rollback ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
