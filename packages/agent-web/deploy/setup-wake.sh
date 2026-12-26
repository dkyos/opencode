#!/usr/bin/env bash
# Wakes the app for scheduled flows (safe to re-run, e.g. after WAKE_HOURS changed)
#
#   - SA agent-wake@, let through IAP; the gateway lets it call /agent-api/wake only (WAKE_EMAIL)
#   - Cloud Scheduler job "agent-wake" at WAKE_HOURS
#
# Usage: ./packages/agent-web/deploy/setup-wake.sh   (needs WAKE_HOURS in config.env, and a deploy with it)
# Stop:  gcloud scheduler jobs pause agent-wake --location=<region>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
[[ -f "${HERE}/config.env" ]] && set -a && . "${HERE}/config.env" && set +a

P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
R="${REGION:-asia-northeast1}"
[[ "${WAKE_HOURS:-}" =~ ^[0-9]{1,2}(,[0-9]{1,2})*$ ]] || { echo "✗ WAKE_HOURS required, e.g. 8,9,18 (deploy/config.env)" >&2; exit 1; }
WAKE_SA="agent-wake@${P}.iam.gserviceaccount.com"

if ! gcloud iam service-accounts describe "${WAKE_SA}" --project="${P}" >/dev/null 2>&1; then
  gcloud iam service-accounts create agent-wake --display-name="wakes agent for scheduled flows" --project="${P}" --format=none
  sleep 5 # the new account takes a moment to show up
fi
gcloud iap web add-iam-policy-binding --member="serviceAccount:${WAKE_SA}" --role=roles/iap.httpsResourceAccessor \
  --region="${R}" --resource-type=cloud-run --service=agent --project="${P}" --format=none
echo "✓ agent-wake → IAP of agent"

URL="$(gcloud run services describe agent --region="${R}" --project="${P}" --format='value(status.url)')"
CLIENT_ID="$(gcloud iap settings get --project="${P}" --resource-type=cloud-run --region="${R}" \
  --service=agent --format='value(accessSettings.oauthSettings.clientId)')"
[[ -n "${CLIENT_ID}" ]] || { echo "✗ OAuth client not found on agent IAP settings" >&2; exit 1; }

verb=create
gcloud scheduler jobs describe agent-wake --location="${R}" --project="${P}" >/dev/null 2>&1 && verb=update
gcloud scheduler jobs "${verb}" http agent-wake --location="${R}" --project="${P}" --format=none \
  --schedule="0 ${WAKE_HOURS} * * *" --time-zone="${AGENT_TIMEZONE:-Asia/Seoul}" \
  --uri="${URL}/agent-api/wake" --http-method=POST --attempt-deadline=30m \
  --max-retry-attempts=2 --min-backoff=30s \
  --oidc-service-account-email="${WAKE_SA}" --oidc-token-audience="${CLIENT_ID}"
echo "✓ Cloud Scheduler agent-wake at ${WAKE_HOURS} (${AGENT_TIMEZONE:-Asia/Seoul})"
