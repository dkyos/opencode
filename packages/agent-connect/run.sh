#!/usr/bin/env bash
# agent-connect — run script
#
# Usage:
#   ./run.sh dev      both sides on this machine without sign-in: pages on :8090, tool calls on :8091
#   ./run.sh deploy   Cloud Build from local source → Cloud Run "connect" and "connect-mcp"
#
# First deploy: deploy/setup-gcp.sh → ./run.sh deploy → deploy/setup-services.sh

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${HERE}/../agent-web/deploy/config.env"

case "${1:-help}" in
  dev)
    cd "${HERE}" && ROLE=local exec bun run src/main.ts
    ;;
  deploy)
    # shellcheck disable=SC1090
    [[ -f "${CONFIG}" ]] && set -a && . "${CONFIG}" && set +a
    : "${ADMIN_EMAILS:?ADMIN_EMAILS required (packages/agent-web/deploy/config.env)}"
    : "${CONNECT_ADMIN_URL:?CONNECT_ADMIN_URL required (packages/agent-web/deploy/config.env)}"
    P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
    cd "${HERE}/../.." && exec gcloud builds submit --config=packages/agent-connect/deploy/cloudbuild.yaml \
      --substitutions="^;^_ADMIN_EMAILS=${ADMIN_EMAILS};_ADMIN_URL=${CONNECT_ADMIN_URL};_REGION=${REGION:-asia-northeast1}" \
      --project="${P}" .
    ;;
  *)
    grep -E '^#( |$)' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
esac
