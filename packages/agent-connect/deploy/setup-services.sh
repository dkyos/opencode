#!/usr/bin/env bash
# One-time setup AFTER the first deploy (safe to re-run)
#
#   - connect-mcp: agent-run@ may call it
#   - connect: IAP for ADMIN_EMAILS and the domain, as for agent-web
#
# Usage: ./packages/agent-connect/deploy/setup-services.sh   (settings: packages/agent-web/deploy/config.env)

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="${HERE}/../../agent-web/deploy"
# shellcheck disable=SC1091
[[ -f "${WEB}/config.env" ]] && set -a && . "${WEB}/config.env" && set +a

P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
R="${REGION:-asia-northeast1}"
gcloud run services add-iam-policy-binding connect-mcp --region="${R}" --project="${P}" --format=none \
  --member="serviceAccount:agent-run@${P}.iam.gserviceaccount.com" --role=roles/run.invoker
echo "✓ agent-run → connect-mcp run.invoker"

"${WEB}/setup-iap-domain.sh" connect "${CONNECT_SUBDOMAIN:-connect}"

NUM="$(gcloud projects describe "${P}" --format='value(projectNumber)')"
echo "→ then set in packages/agent-web/deploy/config.env and deploy agent-web:"
echo "  AGENT_CONNECT_URL=https://connect-mcp-${NUM}.${R}.run.app"
