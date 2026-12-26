#!/usr/bin/env bash
# One-time setup BEFORE the first deploy (safe to re-run)
#
#   - runtime SA connect-run@, which app-deployer@ may deploy with
#   - Firestore database "connect", the only one connect-run@ may use
#   - secret connect--MASTER_KEY, which only connect-run@ is given here
#   - Artifact Registry repository "connect"
#
# Usage: ./packages/agent-connect/deploy/setup-gcp.sh   (settings: packages/agent-web/deploy/config.env)

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="${HERE}/../../agent-web/deploy/config.env"
# shellcheck disable=SC1090
[[ -f "${CONFIG}" ]] && set -a && . "${CONFIG}" && set +a

P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
R="${REGION:-asia-northeast1}"
RUN_SA="connect-run@${P}.iam.gserviceaccount.com"
[[ -n "${P}" ]] || { echo "✗ PROJECT required" >&2; exit 1; }

# Not through gcp-infra/onboard-service.sh: that grants appRuntime, which reaches every Firestore database.
if ! gcloud iam service-accounts describe "${RUN_SA}" --project="${P}" >/dev/null 2>&1; then
  gcloud iam service-accounts create connect-run --display-name="connect Cloud Run runtime" --project="${P}" --format=none
  sleep 5 # the new account takes a moment to show up
fi
gcloud iam service-accounts add-iam-policy-binding "${RUN_SA}" \
  --member="serviceAccount:app-deployer@${P}.iam.gserviceaccount.com" \
  --role=roles/iam.serviceAccountUser --project="${P}" --format=none
echo "✓ app-deployer → actAs connect-run"

if ! gcloud firestore databases describe --database=connect --project="${P}" >/dev/null 2>&1; then
  gcloud firestore databases create --database=connect --location="${R}" --type=firestore-native \
    --delete-protection --project="${P}" --format=none
fi
for collection in approvals log logins locks; do
  gcloud firestore fields ttls update expires --collection-group="${collection}" --enable-ttl --async \
    --database=connect --project="${P}" --format=none
done
gcloud projects add-iam-policy-binding "${P}" --member="serviceAccount:${RUN_SA}" --role=roles/datastore.user \
  --condition="title=connect-database-only,expression=resource.name == \"projects/${P}/databases/connect\"" \
  --quiet --format=none
echo "✓ Firestore database connect ← connect-run"

# Never replaced: without it nothing in the database can be read any more.
if ! gcloud secrets describe connect--MASTER_KEY --project="${P}" >/dev/null 2>&1; then
  openssl rand -base64 32 | gcloud secrets create connect--MASTER_KEY --data-file=- --project="${P}" --format=none
fi
gcloud secrets add-iam-policy-binding connect--MASTER_KEY --member="serviceAccount:${RUN_SA}" \
  --role=roles/secretmanager.secretAccessor --project="${P}" --format=none
echo "✓ secret connect--MASTER_KEY ← connect-run"

if ! gcloud artifacts repositories describe connect --location="${R}" --project="${P}" >/dev/null 2>&1; then
  gcloud artifacts repositories create connect --repository-format=docker --location="${R}" \
    --description="agent-connect (connection gateway)" --project="${P}" --format=none
fi
echo "✓ Artifact Registry ${R}/connect"
