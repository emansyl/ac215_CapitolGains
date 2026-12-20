# Shared settings for the deploy scripts. Edit these, then: source config.sh
export PROJECT_ID="${PROJECT_ID:-capitolgains-512204}"
export REGION="${REGION:-us-central1}"          # Tier 1 region: larger Cloud Run free tier
export REPO="capitolgains"                        # Artifact Registry repo for our images
export BUCKET="${PROJECT_ID}-data"                # raw data + manifest.json (replaces the local ./data folder)
export RUNTIME_SA="capitolgains-runtime@${PROJECT_ID}.iam.gserviceaccount.com"  # identity every service/job runs as
export IMAGE_PREFIX="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}"
export DB_SECRET="capitolgains-database-url"      # Secret Manager secret holding the Postgres connection string
export SEC_SECRET="capitolgains-sec-user-agent"   # Secret Manager secret holding the SEC contact string
export SITE_AUTH_SECRET="capitolgains-site-auth"  # salted password hash + session signing key (setup_site_auth.sh)
export SITE_AUTH_HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")/../frontend-app/scripts" && pwd)/site-auth-config.cjs"
# Cloud SQL (Postgres + pgvector). Cloud Run reaches it over a Unix socket at /cloudsql/<connection name>.
export SQL_INSTANCE="capitolgains-db"
export SQL_TIER="${SQL_TIER:-db-f1-micro}"        # smallest shared-core tier; our data is ~30 MB
export DB_NAME="capitolgains"
export DB_USER="capitolgains"
export SQL_CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
# MS5 Kubernetes (GKE Standard). Zonal: Google's free tier covers the management fee of one zonal cluster.
export GKE_CLUSTER="${GKE_CLUSTER:-capitolgains-gke}"
export GKE_ZONE="${GKE_ZONE:-us-central1-a}"
export K8S_NAMESPACE="capitolgains"
