#!/usr/bin/env bash
# One-time setup BEFORE the first deploy (safe to re-run)
#
#   - runtime SA agent-run@ + secret agent--ANTHROPIC_API_KEY via gcp-infra/onboard-service.sh
#   - Artifact Registry repository "agent"
#
# Then add the key without printing it:
#   gcloud secrets versions add agent--ANTHROPIC_API_KEY --data-file=- --project=<project>   (paste, Ctrl-D)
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

PROJECT="${P}" "${INFRA}/onboard-service.sh" agent ANTHROPIC_API_KEY

if ! gcloud artifacts repositories describe agent --location="${R}" --project="${P}" >/dev/null 2>&1; then
  gcloud artifacts repositories create agent --repository-format=docker --location="${R}" \
    --description="agent-web (opencode web UI)" --project="${P}" --format=none
fi
echo "✓ Artifact Registry ${R}/agent"

if [[ -z "$(gcloud secrets versions list agent--ANTHROPIC_API_KEY --project="${P}" --limit=1 --format='value(name)' 2>/dev/null)" ]]; then
  echo "! agent--ANTHROPIC_API_KEY has no version yet:"
  echo "  gcloud secrets versions add agent--ANTHROPIC_API_KEY --data-file=- --project=${P}"
fi
