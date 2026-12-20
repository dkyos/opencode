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
