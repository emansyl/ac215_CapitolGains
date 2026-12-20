#!/usr/bin/env bash
# One-time password setup or rotation. Stores a salted password hash and random signing key, never the password.
set -euo pipefail
cd "$(dirname "$0")" && source config.sh
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"; unset password confirmation' EXIT
read -r -s -p 'Shared site password (at least 12 characters): ' password
printf '\n'
read -r -s -p 'Confirm password: ' confirmation
printf '\n'
[[ $password == "$confirmation" ]] || { echo 'Passwords did not match.' >&2; exit 1; }
printf '%s' "$password" | node "$SITE_AUTH_HELPER" create > "$work/config.json"
unset password confirmation
if gcloud secrets describe "$SITE_AUTH_SECRET" --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud secrets versions add "$SITE_AUTH_SECRET" --project "$PROJECT_ID" --data-file="$work/config.json" >/dev/null
else
  gcloud secrets create "$SITE_AUTH_SECRET" --project "$PROJECT_ID" --replication-policy=user-managed --locations="$REGION" --data-file="$work/config.json" >/dev/null
fi
for account in "$RUNTIME_SA" "capitolgains-deployer@${PROJECT_ID}.iam.gserviceaccount.com"; do
  gcloud secrets add-iam-policy-binding "$SITE_AUTH_SECRET" --project "$PROJECT_ID" \
    --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor >/dev/null
done
echo 'Site auth secret is ready. Deploy the frontend on Cloud Run and GKE to apply it.'
echo 'Rotation changes the shared password and invalidates old sessions once all frontend instances are updated.'
