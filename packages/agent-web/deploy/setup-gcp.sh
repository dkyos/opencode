#!/usr/bin/env bash
# One-time setup BEFORE the first deploy (safe to re-run)
#
#   - runtime SA agent-run@, which app-deployer@ may deploy with
#   - Vertex AI API + agent-run ← aiplatform.user (Gemini through ADC, no API key)
#   - Artifact Registry repository "agent"
#
# Usage: ./packages/agent-web/deploy/setup-gcp.sh

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
[[ -f "${HERE}/config.env" ]] && set -a && . "${HERE}/config.env" && set +a

P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
R="${REGION:-asia-northeast1}"
RUN_SA="agent-run@${P}.iam.gserviceaccount.com"
[[ -n "${P}" ]] || { echo "✗ PROJECT required" >&2; exit 1; }

# Not through gcp-infra/onboard-service.sh: that grants appRuntime, which reads and writes the Firestore data of every
# service in the project, and the agent's shell can use whatever this account may do.
if ! gcloud iam service-accounts describe "${RUN_SA}" --project="${P}" >/dev/null 2>&1; then
  gcloud iam service-accounts create agent-run --display-name="agent Cloud Run runtime" --project="${P}" --format=none
  sleep 5 # the new account takes a moment to show up
fi
gcloud iam service-accounts add-iam-policy-binding "${RUN_SA}" \
  --member="serviceAccount:app-deployer@${P}.iam.gserviceaccount.com" \
  --role=roles/iam.serviceAccountUser --project="${P}" --format=none
echo "✓ app-deployer → actAs agent-run"

gcloud services enable aiplatform.googleapis.com --project="${P}"
gcloud projects add-iam-policy-binding "${P}" --member="serviceAccount:${RUN_SA}" \
  --role=roles/aiplatform.user --condition=None --quiet --format=none
echo "✓ agent-run ← aiplatform.user"

if ! gcloud artifacts repositories describe agent --location="${R}" --project="${P}" >/dev/null 2>&1; then
  gcloud artifacts repositories create agent --repository-format=docker --location="${R}" \
    --description="agent-web (opencode web UI)" --project="${P}" --format=none
fi
echo "✓ Artifact Registry ${R}/agent"

# State bucket: the gateway saves the workspace and sessions here (see server/state.ts). Old snapshots stay as
# noncurrent versions for 30 days so a bad one can be rolled back.
B="${STATE_BUCKET:-${P}-agent-state}"
if ! gcloud storage buckets describe "gs://${B}" --project="${P}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${B}" --project="${P}" --location="${R}" \
    --uniform-bucket-level-access --public-access-prevention --format=none
fi
gcloud storage buckets update "gs://${B}" --versioning --format=none
LIFECYCLE="$(mktemp)"
cat > "${LIFECYCLE}" <<'JSON'
{"rule": [
  {"action": {"type": "Delete"}, "condition": {"isLive": false, "daysSinceNoncurrentTime": 30}},
  {"action": {"type": "Delete"}, "condition": {"isLive": false, "numNewerVersions": 50}}
]}
JSON
gcloud storage buckets update "gs://${B}" --lifecycle-file="${LIFECYCLE}" --format=none
rm -f "${LIFECYCLE}"
gcloud storage buckets add-iam-policy-binding "gs://${B}" \
  --member="serviceAccount:${RUN_SA}" --role=roles/storage.objectUser --format=none
echo "✓ gs://${B} (versioned) ← agent-run objectUser"
