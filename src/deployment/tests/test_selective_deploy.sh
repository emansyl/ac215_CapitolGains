#!/usr/bin/env bash
# Runs 7_deploy_frontend_upgrade.sh against fake gcloud/curl executables that record every call, then checks
# the recorded commands: explicit project/region everywhere, only the intended services, no env replacement.
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"; LOG="$WORK/gcloud.log"; : > "$LOG"
cat > "$WORK/bin/gcloud" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "secrets describe"*) echo 'Secret metadata access is not granted to the deployer' >&2; exit 1 ;;
  "builds submit"*) echo "build-$RANDOM" ;;
  "builds describe"*) echo SUCCESS ;;
  *"value(status.url)"*) echo "https://$4.fake" ;;
  *"latestReadyRevisionName"*) echo "$4-rev-${FAKE_GEN:-1}" ;;
  *"timeoutSeconds"*) case "$4" in llm) echo "${FAKE_LLM_TIMEOUT:-60}" ;; frontend-app) echo "${FAKE_FE_TIMEOUT:-300}" ;; *) echo 60 ;; esac ;;
  *"containers[0].image"*) echo "registry/$4:old" ;;
  *"status.traffic"*) printf '%s\n100\n' "$4-rev-1" ;;
esac
FAKE
cat > "$WORK/bin/curl" <<'FAKE'
#!/usr/bin/env bash
url="${@: -1}"; wfmt=""; prev=""
for a in "$@"; do [ "$prev" = "-w" ] && wfmt=$a; prev=$a; done
code=200; body='{}'
case "$url" in
  */members\?limit=1) body='{"members":[],"snapshot_version":"sha256:abc"}' ;;
  */api/unknown) code=404 ;;
  */api/config) body='{"demo_data":false}' ;;
esac
if [ -n "$wfmt" ]; then printf "${wfmt//%\{http_code\}/$code}"; else printf '%s' "$body"; fi
FAKE
chmod +x "$WORK/bin/"*
export PATH="$WORK/bin:$PATH" FAKE_LOG="$LOG" RELEASE_DIR="$WORK/releases" CLOUDSDK_CORE_PROJECT=wrong-ambient-project
export SITE_AUTH_CONFIG="$(printf '%s' 'ci-only-long-password' | node "$HERE/../frontend-app/scripts/site-auth-config.cjs" create)"
fail=0; check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }

"$HERE/7_deploy_frontend_upgrade.sh" inventory > /dev/null
check "inventory is read-only (describe only)" '! grep -vq "^run services describe" "$LOG"'
check "inventory records previous frontend revision" 'grep -q "^FRONTEND_APP_REVISION=frontend-app-rev-1$" "$RELEASE_DIR/previous.env"'

: > "$LOG"; FAKE_GEN=2 TAG=abc1234 "$HERE/7_deploy_frontend_upgrade.sh" release > "$WORK/release.out"
check "every gcloud call names the project" '! grep -v -- "--project capitolgains-512204" "$LOG" | grep -q .'
check "every run call names the region" '! grep "^run " "$LOG" | grep -v -- "--region us-central1" | grep -q .'
check "builds only frontend-app and trade-matcher" '[ "$(grep "^builds submit" "$LOG" | sed -E "s#builds submit \.\./([a-z-]+).*#\1#" | sort | tr "\n" " ")" = "frontend-app trade-matcher " ]'
check "deploys only trade-matcher-api then frontend-app" '[ "$(grep "^run deploy" "$LOG" | cut -d" " -f3 | tr "\n" " ")" = "trade-matcher-api frontend-app " ]'
check "never replaces env vars or secrets" '! grep -E -- "--set-env-vars|--set-secrets|--clear-env-vars|--set-cloudsql" "$LOG"'
check "API keeps env, only updates IMAGE_TAG" 'grep "^run deploy trade-matcher-api" "$LOG" | grep -q -- "--update-env-vars IMAGE_TAG=abc1234"'
check "frontend timeout stays 300 (never lowered)" 'grep "^run deploy frontend-app" "$LOG" | grep -q -- "--timeout 300"'
check "frontend keeps auth enabled and its Secret Manager reference" 'grep "^run deploy frontend-app" "$LOG" | grep -q -- "--update-secrets SITE_AUTH_CONFIG=capitolgains-site-auth:latest --update-env-vars SITE_AUTH_REQUIRED=1"'
check "llm timeout raised 60 -> 180, no image" 'grep -q "^run services update llm .* --timeout 180" "$LOG" && ! grep "llm" "$LOG" | grep -q -- "--image"'
check "llm and model-deploy never deployed" '! grep -E "^run deploy (llm|model-deploy)|run jobs" "$LOG"'
check "API deployed before frontend" '[ "$(grep -n "^run deploy trade-matcher-api" "$LOG" | cut -d: -f1)" -lt "$(grep -n "^run deploy frontend-app" "$LOG" | cut -d: -f1)" ]'
check "release file records new revisions" 'grep -q "NEW_FRONTEND_APP_REVISION=frontend-app-rev-2" "$RELEASE_DIR/release-abc1234.env"'
check "post-deploy checks passed" 'grep -q "Automated checks passed" "$WORK/release.out"'

: > "$LOG"; FAKE_FE_TIMEOUT=60 FAKE_LLM_TIMEOUT=300 TAG=abc1234 "$HERE/7_deploy_frontend_upgrade.sh" release > /dev/null
check "frontend timeout raised 60 -> 180" 'grep "^run deploy frontend-app" "$LOG" | grep -q -- "--timeout 180"'
check "llm untouched when already >= 180" '! grep -q "^run services update llm" "$LOG"'

: > "$LOG"; "$HERE/7_deploy_frontend_upgrade.sh" rollback > /dev/null
check "rollback restores recorded revisions, frontend first" '[ "$(grep "update-traffic" "$LOG" | sed -E "s/.*update-traffic ([a-z-]+) .*--to-revisions ([^ ]+).*/\1=\2/" | tr "\n" " ")" = "frontend-app=frontend-app-rev-1=100 trade-matcher-api=trade-matcher-api-rev-1=100 " ]'
check "rollback restores llm timeout below 180" 'grep -q "^run services update llm .* --timeout 60" "$LOG"'
check "rollback names project everywhere" '! grep -v -- "--project capitolgains-512204" "$LOG" | grep -q .'

# A describe failure (e.g. wrong account) must not overwrite recorded rollback state.
cp "$RELEASE_DIR/previous.env" "$WORK/good.env"; cp "$WORK/bin/gcloud" "$WORK/gcloud.ok"
cat > "$WORK/bin/gcloud" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"; echo "PERMISSION_DENIED" >&2; exit 1
FAKE
chmod +x "$WORK/bin/gcloud"
if "$HERE/7_deploy_frontend_upgrade.sh" inventory >/dev/null 2>&1; then echo "FAIL inventory must fail without access"; fail=1; else echo "ok   inventory fails without access"; fi
check "failed inventory keeps previous state" 'cmp -s "$WORK/good.env" "$RELEASE_DIR/previous.env"'
cp "$WORK/gcloud.ok" "$WORK/bin/gcloud"

# The broad CD path (deploy.yml -> 3_deploy.sh) must keep the same project pinning and 180 s timeouts.
: > "$LOG"; TAG=abc1234 "$HERE/3_deploy.sh" > /dev/null
check "3_deploy: every gcloud call names the project" '! grep -v -- "--project capitolgains-512204" "$LOG" | grep -q .'
check "3_deploy: frontend and llm keep timeout 300 (never below 180)" 'grep "^run deploy frontend-app" "$LOG" | grep -q -- "--timeout 300" && grep "^run deploy llm" "$LOG" | grep -q -- "--timeout 300"'
check "3_deploy: auth secret and fail-closed flag are configured" 'grep "^run deploy frontend-app" "$LOG" | grep -q "SITE_AUTH_CONFIG=capitolgains-site-auth:latest" && grep "^run deploy frontend-app" "$LOG" | grep -q "SITE_AUTH_REQUIRED=1"'
check "3_deploy: preflight works with secretAccessor permissions only" 'head -1 "$LOG" | grep -q "^secrets versions access latest --secret capitolgains-site-auth --project capitolgains-512204$"'

( cd "$WORK" && TAG= "$HERE/7_deploy_frontend_upgrade.sh" release >/dev/null 2>&1 ) && { echo "FAIL release without TAG must fail"; fail=1; } || echo "ok   release without TAG refuses"
exit $fail
