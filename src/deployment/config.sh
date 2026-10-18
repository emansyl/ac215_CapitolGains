# Shared settings for the deploy scripts. Edit these, then: source config.sh
export PROJECT_ID="${PROJECT_ID:-capitolgains-ac215}"
export REGION="${REGION:-us-central1}"          # Tier 1 region: larger Cloud Run free tier
export REPO="capitolgains"                        # Artifact Registry repo for our images
export BUCKET="${PROJECT_ID}-data"                # raw data + manifest.json (replaces the local ./data folder)
export RUNTIME_SA="capitolgains-runtime@${PROJECT_ID}.iam.gserviceaccount.com"  # identity every service/job runs as
export IMAGE_PREFIX="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}"
export DB_SECRET="capitolgains-database-url"      # Secret Manager secret holding the Postgres connection string
export SEC_SECRET="capitolgains-sec-user-agent"   # Secret Manager secret holding the SEC contact string
