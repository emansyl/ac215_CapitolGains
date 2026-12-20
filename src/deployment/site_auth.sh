#!/usr/bin/env bash
# Source from deployment scripts. Never print credentials or bearer tokens.
load_site_auth() {
  SITE_AUTH_CONFIG="${SITE_AUTH_CONFIG:-$(gcloud secrets versions access latest --secret "$SITE_AUTH_SECRET" --project "$PROJECT_ID")}"
  export SITE_AUTH_CONFIG
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::add-mask::%s\n' "$SITE_AUTH_CONFIG"; fi
}
site_auth_token() {
  SITE_AUTH_TOKEN=$(printf '%s' "$SITE_AUTH_CONFIG" | node "$SITE_AUTH_HELPER" token)
  export SITE_AUTH_TOKEN
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::add-mask::%s\n' "$SITE_AUTH_TOKEN"; fi
}
