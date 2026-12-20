#!/usr/bin/env bash
# One-time setup BEFORE the first deploy (safe to re-run)
#
#   - runtime SA agent-run@ via gcp-infra/onboard-service.sh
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
INFRA="${INFRA_DIR:-$HOME/github/1_dkyos/gcp-infra}"
[[ -n "${P}" ]] || { echo "✗ PROJECT required" >&2; exit 1; }

PROJECT="${P}" "${INFRA}/onboard-service.sh" agent

gcloud services enable aiplatform.googleapis.com --project="${P}"
gcloud projects add-iam-policy-binding "${P}" --member="serviceAccount:agent-run@${P}.iam.gserviceaccount.com" \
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
  --member="serviceAccount:agent-run@${P}.iam.gserviceaccount.com" --role=roles/storage.objectUser --format=none
echo "✓ gs://${B} (versioned) ← agent-run objectUser"
