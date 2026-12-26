#!/usr/bin/env bash
# One-time setup AFTER the first deploy (safe to re-run)
#
#   - IAP on the Cloud Run service (default "agent"), reusing the OAuth client of another IAP service (OAUTH_SERVICE)
#   - IAP service agent → run.invoker, admin user → iap.httpsResourceAccessor
#   - <SUBDOMAIN>.<ROOT_DOMAIN> mapping + CNAME via gcp-infra/map-domain.sh
#
# Usage: ./packages/agent-web/deploy/setup-iap-domain.sh [service subdomain]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
[[ -f "${HERE}/config.env" ]] && set -a && . "${HERE}/config.env" && set +a

P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
R="${REGION:-asia-northeast1}"
S="${1:-agent}"
ADMIN="${ADMIN_EMAILS:-}"
[[ -n "${ADMIN}" ]] || { echo "✗ ADMIN_EMAILS required (deploy/config.env)" >&2; exit 1; }
INFRA="${INFRA_DIR:-$HOME/github/1_dkyos/gcp-infra}"
OAUTH_SERVICE="${OAUTH_SERVICE:?OAUTH_SERVICE required (deploy/config.env): a Cloud Run service whose IAP OAuth client to reuse}"
OAUTH_SECRET="${OAUTH_SECRET:?OAUTH_SECRET required (deploy/config.env): Secret Manager secret holding that client secret}"
NUM="$(gcloud projects describe "${P}" --format='value(projectNumber)')"

CLIENT_ID="$(gcloud iap settings get --project="${P}" --resource-type=cloud-run --region="${R}" \
  --service="${OAUTH_SERVICE}" --format='value(accessSettings.oauthSettings.clientId)')"
[[ -n "${CLIENT_ID}" ]] || { echo "✗ OAuth client not found on ${OAUTH_SERVICE} IAP settings" >&2; exit 1; }

gcloud run services update "${S}" --region="${R}" --iap --project="${P}" --format=none
echo "✓ IAP enabled on ${S}"

gcloud run services add-iam-policy-binding "${S}" --region="${R}" --project="${P}" --format=none \
  --member="serviceAccount:service-${NUM}@gcp-sa-iap.iam.gserviceaccount.com" --role=roles/run.invoker
echo "✓ IAP service agent → run.invoker"

tmp="$(mktemp)"
trap 'rm -f "${tmp}"' EXIT
printf 'accessSettings:\n  oauthSettings:\n    clientId: %s\n    clientSecret: %s\n' "${CLIENT_ID}" \
  "$(gcloud secrets versions access latest --secret="${OAUTH_SECRET}" --project="${P}")" > "${tmp}"
gcloud iap settings set "${tmp}" --project="${P}" --resource-type=cloud-run --region="${R}" --service="${S}" --format=none
echo "✓ IAP OAuth client set"

IFS=',' read -ra admins <<<"${ADMIN_EMAILS}"
for a in "${admins[@]}"; do
  gcloud iap web add-iam-policy-binding --member="user:${a// /}" --role=roles/iap.httpsResourceAccessor \
    --region="${R}" --resource-type=cloud-run --service="${S}" --project="${P}" --format=none
  echo "✓ ${a// /} → iap.httpsResourceAccessor"
done

PROJECT="${P}" "${INFRA}/map-domain.sh" "${S}" "${2:-${SUBDOMAIN:-agent}}" "${R}"
