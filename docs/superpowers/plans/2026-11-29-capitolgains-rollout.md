# Verification and switchover runbook

Companion to the November 29 implementation plan. These are future execution commands/checks, not a record of deployment. Daniel permits downtime; preserve a simple ordered release and explicit rollback. Planning authorization is not an instruction to run these deployment commands now.

## Preconditions and environment recovery

- [ ] All task branches/commits integrated, task reviews closed, production build and relevant Node/UI/Python/browser tests passing. Docker image smoke complete once daemon is available. If Docker is still paused, unpause through the supported local interface or use an authorized remote build/CI; do not silently call the image tested.
- [ ] Use an existing authorized GCP login/session after reauthentication. No credential-file hunting, secret-value export, token printing or copying production DATABASE_URL into fixtures. A successful public report response proves report readability through the app, not direct local DB access.
- [ ] Select explicit project `capitolgains-512204`, region `us-central1` on every cloud command. Current local ambient default is another project. Do not use global `gcloud config set project` as a hidden prerequisite.
- [ ] Determine whether merge-to-main CD or selective manual deployment is the one release owner. Existing `.github/workflows/deploy.yml` rebuilds/deploys broad service set on main. Do not start a manual switchover while that workflow is running, and do not push/merge lanes separately to main.

## Read-only inventory after login

Capture safe fields only in release notes (no env values or connection strings):

```bash
gcloud run services describe frontend-app --project capitolgains-512204 --region us-central1 --format='json(status.url,status.traffic,status.latestReadyRevisionName,spec.template.spec.timeoutSeconds,spec.template.spec.containers[0].image)'
gcloud run services describe trade-matcher-api --project capitolgains-512204 --region us-central1 --format='json(status.url,status.traffic,status.latestReadyRevisionName,spec.template.spec.timeoutSeconds,spec.template.spec.containers[0].image)'
gcloud run services describe llm --project capitolgains-512204 --region us-central1 --format='json(status.url,status.traffic,spec.template.spec.timeoutSeconds)'
gcloud storage objects describe gs://capitolgains-512204-models/trade-matcher/predictions/latest.txt --project capitolgains-512204 --format='json(name,size,generation,updateTime)'
gcloud storage objects describe gs://capitolgains-512204-models/trade-matcher/production.json --project capitolgains-512204 --format='json(name,size,generation,updateTime)'
```

- [ ] Record previous frontend/API traffic revision names and images, prediction source/version, report snapshot and pointer generations. If traffic is split, preserve the complete map, not merely latestReadyRevisionName.
- [ ] Resolve only non-secret model/prediction artifact pointer values through existing storage access; do not run the pipeline or move pointers. Keep them unchanged through release. Pin immutable resolved URIs in the new API revision if needed for reproducible rollback, preserving existing model selection.
- [ ] Check secret reference names, runtime service account and Cloud SQL binding through field-limited inspection. Preserve them during deployment; do not export a full service YAML containing env values into docs.

## Build and deployment order

- [ ] Build only `frontend-app trade-matcher` images using the existing override. Existing script must receive process-local project selection until explicit --project fixes land:

```bash
CLOUDSDK_CORE_PROJECT=capitolgains-512204 PROJECT_ID=capitolgains-512204 REGION=us-central1 SERVICES_OVERRIDE='frontend-app trade-matcher' TAG="$TAG" ./src/deployment/2_build_images.sh
```

`TAG` must be the integrated tested commit's image tag. Do not build llm/model-deploy or run data jobs for this UI change. For CD-driven release, ensure its validated configuration provides equivalent images/order; do not invoke both paths.

- [ ] Deploy API first, preserving identity/resources/env/secrets. Verify existing `/match` and `/trades/NVDA` compatibility plus `/members` before frontend promotion. API `/health` HTTP 200 alone is insufficient: require a non-null loaded snapshot; model status can still be loading if browsing works.
- [ ] Deploy frontend with tested image/modules/dist, existing secret references and Cloud SQL attachment. Use `--timeout=180s` and preserve existing resources/auth. If a candidate tag/no-traffic check is convenient, use it; it is optional, not a zero-downtime requirement. Otherwise an ordered immediate switchover is acceptable.
- [ ] LLM effective timeout must exceed app generation timeout; raise to 180s if below it without replacing the image/model. Public/frontend calls stay same-origin; private metadata auth remains server-side.
- [ ] Promote API then frontend if candidates were used. Store exact revisions and time. Do not leave mixed manual/CD traffic edits unexplained.

Selective frontend example, after actual image and prior revision are recorded:

```bash
gcloud run deploy frontend-app --project capitolgains-512204 --region us-central1 --image "us-central1-docker.pkg.dev/capitolgains-512204/capitolgains/frontend-app:$TAG" --timeout=180s
```

Omitting env/secret replacement flags preserves current bindings; confirm current gcloud behavior before execution. Never paste placeholder secret values. The API deploy follows the same update principle with its own image/service and the existing prediction/model env.

## Live acceptance checks

Use bounded individual calls (e.g. curl connect timeout 8s/max-time 25s for ordinary routes). Poll readiness only within a named bounded release window, report outcomes, and distinguish liveness from loaded-data readiness. Generation has a separate 150s browser/HTTP limit.

- [ ] `/health` succeeds; root lands on House Members; direct `/members/:id` and company routes load actual built assets; nonexistent `/api` path remains JSON 404.
- [ ] `/api/members` returns nonempty loaded snapshot (or a truthful loaded-empty result); select an ID from response, verify cross-ticker history, source links, null fields and page-two version checks. Compare directory count/latest date with that member's complete group on a small enough testable case.
- [ ] `/api/trades/NVDA` retains legacy count semantics, adds IDs/version, and member links resolve. Existing supported report `/api/report/NVDA` retains financial data/version. A ticker without financial coverage retains its available trades and clear report-unavailable copy.
- [ ] Use one novel supported question to avoid cache masquerading as streaming. `curl --no-buffer` or a real browser should observe context before model deltas and an authoritative done; record first-context, first-token and completion timestamps plus cached flag. A cached response is separately valid but does not prove incremental generation.
- [ ] Stop a response and verify UI partial/incomplete state; inspect bounded server logs for upstream cancellation without tokens/prompts. A model prefill delay is allowed; hidden indefinite spinning is not. Real Cloud Run streaming is required for live signoff, because local chunk tests do not establish platform delivery behavior.
- [ ] Verify error/empty/interrupted states through controlled fixtures rather than disrupting live services. Capture fresh desktop/mobile evidence; fixture captures display Demo data and live captures identify actual snapshots.

## Rollback and residual limitations

Rollback frontend first if app cannot boot, member links target wrong identities, source scopes are misleading, data becomes falsely empty, or streaming systematically buffers/fails/marks partial output complete. Roll back API next if new snapshot routes break existing matching/ticker clients. Use recorded traffic maps:

```bash
gcloud run services update-traffic frontend-app --project capitolgains-512204 --region us-central1 --to-revisions "$PREVIOUS_FRONTEND_REVISION=100"
gcloud run services update-traffic trade-matcher-api --project capitolgains-512204 --region us-central1 --to-revisions "$PREVIOUS_API_REVISION=100"
```

For previously split traffic restore that exact mapping instead. Re-run health/report/ticker checks after rollback. No DB migration means no destructive rollback command is necessary. Revision rollback can still pick up new mutable pointer contents at cold start; keep pointers unchanged and record resolved URIs for this release.

Delivery notes must retain actual limitations: observed filers only, disclosed amount ranges, no verified legal lateness calculation, incomplete/OCR records, bounded chat summary samples, no member/date-aware conversational filtering, and fixture versus live verification boundaries.
