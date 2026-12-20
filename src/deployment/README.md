# Deployment

## Password access and custom domain

Before deploying the password-protected frontend, run `bash setup_site_auth.sh` from this directory. It prompts for the shared password and stores the hash/signing config in Secret Manager. See [Site access](../../docs/SITE_ACCESS.md) for setup, rotation, authenticated smoke checks and the Cloudflare root-domain DNS procedure. Do not merge the auth deployment changes before the secret is ready.

**Live:** https://frontend-app-64dmk7w5la-uc.a.run.app

Deployed by hand on 2026-10-20 with the scripts below, in GCP project `capitolgains-512204`, region `us-central1`. The first cloud pipeline run produced data snapshot `139f9cc7e3db`, the same ID as the local run documented in [`docs/DATA.md`](../../docs/DATA.md). After the one-time setup in "Continuous deployment", every merge to `main` redeploys automatically.

## Architecture: serverless everything except the database

| Piece | Runs on | Why |
| --- | --- | --- |
| frontend-app | Cloud Run service, public | Scales to zero; pay only while serving |
| model-deploy (embedder) | Cloud Run service, private | Only our service account can call it |
| llm (Gemma 3 1B) | Cloud Run service, private, 4 vCPU / 4 GiB | CPU is enough for 1B; scales to zero |
| data-collector, data-processor | Cloud Run **Jobs** | Batch steps that run on demand, then stop |
| Raw data + `manifest.json` | Cloud Storage bucket, mounted at `/app/data` | Same code as local; DVC remote in MS3 |
| Vector database | **Cloud SQL for PostgreSQL** (pgvector), smallest tier | The one stateful piece; reached only through the Cloud SQL connector |
| Secrets | Secret Manager (`DATABASE_URL`, `SEC_USER_AGENT`) | Never in code or images |

The app code is already cloud-ready. Services read `$PORT`, and with `USE_GCP_AUTH=1` the web app and data-processor attach Google identity tokens when calling the private services. No service account key files are used: Cloud Run hands each container short-lived tokens.

## Steps

```bash
cd src/deployment
# 0. One-time: install gcloud, then `gcloud auth login`. Link billing to the project, and add teammates as Editors.
./1_setup_gcp.sh                     # APIs, Artifact Registry, bucket, Cloud SQL, service account, secrets (prompts for the SEC contact)
./2_build_images.sh                  # Cloud Build: builds and pushes all 5 images, tagged with the git commit
TAG=<printed tag> ./3_deploy.sh      # deploys 3 services + 2 jobs, prints the public URL
./4_run_pipeline.sh                  # runs data-collector then data-processor, prints the data snapshot ID
./teardown.sh                        # deletes services/jobs when you're done (stops compute charges)
```

Settings (project, region, names) are in `config.sh`.

## Continuous deployment (GitHub Actions)

Workflows in `.github/workflows/`:

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | every pull request to `main` or `milestone4`, pushes to `milestone4`, and as the first job of `deploy.yml` | lint and type checks, dependency audits, every test suite with its coverage gate, image builds, browser and seeded-stack system tests, deploy-script tests. One required check, `MS4 CI complete` ([`docs/TESTING.md#ci`](../../docs/TESTING.md#ci)) |
| `deploy.yml` | merge (push) to `main`, or run by hand | runs the same CI checks, then `2_build_images.sh` and `3_deploy.sh` with the commit SHA as the image tag, smoke-tests the live site (rolls Cloud Run back on failure), then `9_deploy_gke.sh` when `GKE_CLUSTER` is set. The manual run has a checkbox to also run `4_run_pipeline.sh` |
| `retrain.yml` | Mondays, merges that change training code, or by hand | `check_new_ptrs.py` counts new House filings. At 25+ (or on a code change) it runs the Vertex pipeline, whose promote gate decides whether the new model ships, then restarts the trade-matcher API on Cloud Run and GKE. See [`docs/ms5/README.md`](../../docs/ms5/README.md#promotion-thresholds) |
| `ml.yml` | pushes to `milestone3` that change ML code | MS3 workflow: deploys only the trade-matcher API; Vertex runs when `src/ml-pipeline/run_request.yaml` changes |

Flow: branch -> pull request (CI must pass) -> merge to `main` -> deploy. Each Cloud Run revision maps to one commit by its tag, so rolling back is `gcloud run services update-traffic <service> --to-revisions <previous>=100`.

One-time setup, after `1_setup_gcp.sh`:

```bash
./5_setup_github_wif.sh   # deploy service account + Workload Identity Federation; sets the repo secrets with gh
```

GitHub authenticates to GCP with Workload Identity Federation: the workflow's OIDC token is exchanged for a short-lived token for `capitolgains-deployer@...`, and only tokens issued for this repository are accepted. There is no service account key to leak or rotate. The deployer account can deploy Cloud Run and submit builds, nothing else. For a reviewed-deploy gate, create a `production` environment in the repo settings and add a required reviewer; the deploy job already targets it.

## Kubernetes on GKE (MS5)

The same images also run on a GKE Standard cluster. Cloud Run stays up as well, so the HTTPS URL above keeps working if the cluster is deleted to save money.

| Piece | Kubernetes object | Notes |
| --- | --- | --- |
| frontend-app | Deployment (2 replicas) + `LoadBalancer` Service on port 80 | Rolling update with `maxUnavailable: 0`. Cloud SQL Auth Proxy runs as a native sidecar and exposes the same `/cloudsql/<instance>` socket Cloud Run uses, so `DATABASE_URL` is unchanged. `TRUST_PROXY=0` and `externalTrafficPolicy: Local` keep the real client IP for the Ask rate limit |
| model-deploy, llm, trade-matcher | Deployment (1 replica each) + `ClusterIP` Service | Reached by name (`http://llm:8080`), so no identity tokens are needed inside the cluster. The LLM gets a 4-CPU limit to match the `num_thread` baked into its model |
| GCP access | Kubernetes SA `capitolgains`, mapped by Workload Identity to `capitolgains-runtime@` | Same roles as on Cloud Run: Cloud SQL client, model bucket, secrets. No key files |
| Secrets | Kubernetes Secret `capitolgains-secrets` | Copied from Secret Manager by `8_setup_gke.sh` |

Manifests live in [`k8s/`](k8s) (kustomize base). `9_deploy_gke.sh` writes a small overlay with this project's registry, image tag, service account, bucket and Cloud SQL instance, applies it, and waits for every rollout. It then runs the same live smoke test as the Cloud Run deploy. If a rollout or the smoke test fails, every Deployment gets `kubectl rollout undo`.

```bash
./8_setup_gke.sh                      # one-time: cluster, IAM, Workload Identity, secret (~6 min)
TAG=<sha7> ./9_deploy_gke.sh          # deploy a build that 2_build_images.sh pushed
./k8s_scale_demo.sh                   # manual scaling 2 -> 5 -> 2, log in docs/ms5/evidence/scaling.log
ON_DEMAND=1 ./8_setup_gke.sh          # add a regular (non-spot) node pool before a live demo
./teardown_gke.sh                     # delete the cluster
```

Manual scaling, by hand:

```bash
kubectl -n capitolgains scale deployment/frontend-app --replicas 5
kubectl -n capitolgains get pods -l app=frontend-app -o wide
curl -sI http://<EXTERNAL-IP>/health | grep -i x-served-by     # repeat: the pod name changes
kubectl -n capitolgains scale deployment/frontend-app --replicas 2
```

To deploy to the cluster on every merge to main, set the repo variables `GKE_CLUSTER=capitolgains-gke` and `GKE_ZONE=us-central1-a`. `deploy.yml` then runs its `deploy-gke` job after the Cloud Run deploy. Without the variable, that job is skipped, so deleting the cluster doesn't break CD.

Cost: GKE's free tier pays the management fee of one zonal cluster. Two spot e2-standard-4 nodes are about $2-3 a day, and an on-demand pool about $6-7 a day.

## Selective frontend + member API release (`7_deploy_frontend_upgrade.sh`)

Rebuilds and redeploys only `trade-matcher-api` and `frontend-app` (plus raising the `llm` request timeout to 180 s
if it is lower). It never rebuilds llm/model-deploy, never redeploys jobs, and never replaces env vars, secrets or
the Cloud SQL attachment. Every call passes `--project`/`--region`, so the ambient gcloud project does not matter.

```bash
gcloud auth login                                    # interactive; required once the session expires
./7_deploy_frontend_upgrade.sh inventory             # read-only; writes releases/previous.env (no env values)
TAG=$(git rev-parse --short HEAD) ./7_deploy_frontend_upgrade.sh release
./7_deploy_frontend_upgrade.sh rollback              # frontend first, then API, to the recorded revisions
```

`release` waits (bounded, 5 min) for `/members` to report a loaded snapshot before switching the frontend, then
checks deep links, API 404, report, members, trades and `demo_data:false`. Use it **or** a merge to main, never both
at once: `deploy.yml` rebuilds everything. `bash tests/test_selective_deploy.sh` checks both scripts with a fake gcloud.
Full procedure: `docs/superpowers/plans/2026-11-29-capitolgains-rollout.md`.

## Affordable options

Sizes for our data: 4,653 chunks x (384-float vector + ~500 characters of text) plus the HNSW index is roughly **20-30 MB**. Even 100 companies with only the newest 10-K each stays under 0.5 GB.

### Database (the only thing that can't scale to zero cheaply)

| Option | Cost | Trade-offs |
| --- | --- | --- |
| **Cloud SQL, `db-f1-micro`** (chosen) | ~$8-10/month, 24/7 | Managed Postgres on GCP with pgvector, automatic backups, no public exposure: no authorized networks, so only Cloud Run with the `cloudsql.client` role and the password can connect. Everything stays in one project |
| GCE e2-micro VM running our pgvector container | $0 under GCP's always-free tier | 1 GB RAM; we patch, back up, and secure it ourselves |
| Neon or Supabase free tiers | $0 | Serverless Postgres with pgvector, but off-GCP; suspends when idle |

How the connection works: `1_setup_gcp.sh` generates the database password, sets it on the Cloud SQL user, and stores the full connection string in Secret Manager as `postgresql://user:password@/capitolgains?host=/cloudsql/<project>:<region>:capitolgains-db`. `3_deploy.sh` attaches the instance to frontend-app and the data-processor job (`--set-cloudsql-instances`), which makes that socket appear inside the container. Both `psycopg` and `node-postgres` read the socket path from the `host=` parameter, so the app code is unchanged from local.

### Compute

| Option | Cost | Trade-offs |
| --- | --- | --- |
| **Cloud Run** (recommended) | Free tier per month: 180,000 vCPU-seconds, 360,000 GiB-seconds, 2M requests (request-based billing, Tier 1 regions) | Scales to zero. The llm at 4 vCPU uses 4 vCPU-seconds per answer-second, so ~6 s answers -> ~7,000 answers/month free. Cold starts take ~5-10 s for the llm |
| Hugging Face Spaces (free CPU) | $0, 2 vCPU / 16 GB | Could host the whole compose stack for a demo, but it's off-GCP and later milestones expect GCP |
| Gemini API instead of self-hosted Gemma | Free tier with rate limits, then per-token | Better answers and no llm container to run, but an API key and data leave our stack |

Images in Artifact Registry are ~3.5 GB total (llm 1.8 GB, model-deploy 0.7 GB, the rest ~0.3 GB each). Past the 0.5 GB free allowance, storage costs about $0.10/GB-month, so **roughly $0.30/month**.

### Paying for it

- Billing is linked to `capitolgains-512204` under one team member's account. Teammates are added as **Editor** on the project so they can view logs, run the jobs and redeploy; cost stays on the one billing account.
- **Course GCP credits:** ask the TFs whether AC215 coupons are available and apply them to this project.

**Expected total with the chosen setup: about $9-11/month** at demo traffic. Almost all of it is the Cloud SQL instance; the rest is Artifact Registry storage plus small Cloud Build charges past the free 120 build-minutes/day. Delete the instance between milestones if credits are tight.

Prices were checked on 2026-10-20 and change often. Confirm on [Cloud Run pricing](https://cloud.google.com/run/pricing) and [Cloud SQL pricing](https://cloud.google.com/sql/pricing).
