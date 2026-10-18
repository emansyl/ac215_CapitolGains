# Deployment (prepared, not yet run)

Everything here is ready to run, but **nothing has been deployed**: the GCP project `capitolgains-ac215` has no billing account linked yet. Cloud Run's free tier still requires one.

## Plan: serverless everything except the database

| Piece | Runs on | Why |
| --- | --- | --- |
| frontend-app | Cloud Run service, public | Scales to zero; pay only while serving |
| model-deploy (embedder) | Cloud Run service, private | Only our service account can call it |
| llm (Gemma 3 1B) | Cloud Run service, private, 4 vCPU / 4 GiB | CPU is enough for 1B; scales to zero |
| data-collector, data-processor | Cloud Run **Jobs** | Batch steps that run on demand, then stop |
| Raw data + `manifest.json` | Cloud Storage bucket, mounted at `/app/data` | Same code as local; DVC remote in MS3 |
| Vector database | **Neon free tier** (see options) | The one stateful piece |
| Secrets | Secret Manager (`DATABASE_URL`, `SEC_USER_AGENT`) | Never in code or images |

The app code is already cloud-ready. Services read `$PORT`, and with `USE_GCP_AUTH=1` the web app and data-processor attach Google identity tokens when calling the private services. No service account key files are used: Cloud Run hands each container short-lived tokens.

## Steps

```bash
cd src/deployment
# 0. One-time: install gcloud, then `gcloud auth login`. Link billing to the project, and add teammates as Editors.
# 1. Create a free Neon project, run `CREATE EXTENSION vector;`, and copy its connection string (ends with ?sslmode=require).
./1_setup_gcp.sh                     # APIs, Artifact Registry, bucket, service account, secrets (prompts for values)
./2_build_images.sh                  # Cloud Build: builds and pushes all 5 images, tagged with the git commit
TAG=<printed tag> ./3_deploy.sh      # deploys 3 services + 2 jobs, prints the public URL
./4_run_pipeline.sh                  # runs data-collector then data-processor, prints the data snapshot ID
./teardown.sh                        # deletes services/jobs when you're done (stops compute charges)
```

Settings (project, region, names) are in `config.sh`.

## Affordable options

Sizes for our data: 4,653 chunks x (384-float vector + ~500 characters of text) plus the HNSW index is roughly **20-30 MB**. Even 100 companies with only the newest 10-K each stays under 0.5 GB.

### Database (the only thing that can't scale to zero cheaply)

| Option | Cost | Trade-offs |
| --- | --- | --- |
| **Neon free** (recommended) | $0. 0.5 GB storage, 100 compute-hours/month, pgvector included | Serverless Postgres that suspends after 5 min idle (first query ~1 s slower). No GCP billing needed for this piece |
| Supabase free | $0. 500 MB, pgvector included | Pauses after 7 days idle (unpause by hand); 2 projects max |
| GCE e2-micro VM running our pgvector container | $0 under GCP's always-free tier (1 VM in us-central1/us-east1/us-west1, 30 GB disk) | 1 GB RAM; we patch and back it up; needs billing linked |
| Cloud SQL (smallest instance) | ~$10/month and up, even when idle | Fully managed, but costs money 24/7; overkill for MS2-MS3 |

### Compute

| Option | Cost | Trade-offs |
| --- | --- | --- |
| **Cloud Run** (recommended) | Free tier per month: 180,000 vCPU-seconds, 360,000 GiB-seconds, 2M requests (request-based billing, Tier 1 regions) | Scales to zero. The llm at 4 vCPU uses 4 vCPU-seconds per answer-second, so ~6 s answers -> ~7,000 answers/month free. Cold starts take ~5-10 s for the llm |
| Hugging Face Spaces (free CPU) | $0, 2 vCPU / 16 GB | Could host the whole compose stack for a demo, but it's off-GCP and later milestones expect GCP |
| Gemini API instead of self-hosted Gemma | Free tier with rate limits, then per-token | Better answers and no llm container to run, but an API key and data leave our stack |

Images in Artifact Registry are ~3.5 GB total (llm 1.8 GB, model-deploy 0.7 GB, the rest ~0.3 GB each). Past the 0.5 GB free allowance, storage costs about $0.10/GB-month, so **roughly $0.30/month**.

### Paying for it

- **Course GCP credits:** ask the TFs whether AC215 coupons are available. This is the cleanest route and avoids the card problem.
- **$300 free trial:** needs a card that passes Google's verification. Per the team chat, one card was declined. Debit cards and virtual cards often fail; a regular credit card usually works.
- One person owns billing and adds the rest of the team as **Editor** on the project, so we aren't all burning separate credits.

**Expected total with the recommended setup: about $0-1/month** at demo traffic. That's the Artifact Registry storage, plus small Cloud Build charges past the free 120 build-minutes/day.

Prices were checked on 2026-10-18 and change often. Confirm on [Cloud Run pricing](https://cloud.google.com/run/pricing) and [Neon pricing](https://neon.com/pricing).
