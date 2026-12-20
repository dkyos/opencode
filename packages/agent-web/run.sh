#!/usr/bin/env bash
# agent-web — run script
#
# Usage:
#   ./run.sh server       local opencode server from source on :4096 (password from OPENCODE_PASSWORD, default "dev")
#   ./run.sh dev          Vite dev server on :5173, proxying /api to the local server
#   ./run.sh build        build the UI (dist/)
#   ./run.sh typecheck    tsc --noEmit
#   ./run.sh deploy       Cloud Build from local source → Cloud Run (needs deploy/config.env)
#
# First deploy: deploy/setup-gcp.sh → ./run.sh deploy → deploy/setup-iap-domain.sh

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${HERE}/../.." && pwd)"
# shellcheck disable=SC1091
[[ -f "${HERE}/deploy/config.env" ]] && set -a && . "${HERE}/deploy/config.env" && set +a
export OPENCODE_PASSWORD="${OPENCODE_PASSWORD:-dev}"

cmd="${1:-dev}"
case "${cmd}" in
  server)
    exec bun run --cwd "${ROOT}/packages/cli" src/index.ts serve --hostname 127.0.0.1 --port 4096
    ;;
  dev)
    cd "${HERE}" && exec bun run dev
    ;;
  build)
    cd "${HERE}" && exec bun run build
    ;;
  typecheck)
    cd "${HERE}" && exec "${ROOT}/node_modules/.bin/tsc" --noEmit -p tsconfig.json
    ;;
  deploy)
    : "${ADMIN_EMAILS:?ADMIN_EMAILS required (deploy/config.env)}"
    P="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
    cd "${ROOT}" && exec gcloud builds submit --config=packages/agent-web/deploy/cloudbuild.yaml \
      --substitutions="^;^_ADMIN_EMAILS=${ADMIN_EMAILS};_REGION=${REGION:-asia-northeast1}" --project="${P}" .
    ;;
  -h|--help|help)
    grep -E '^#( |$)' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "✗ unknown command: ${cmd}  (./run.sh help)" >&2
    exit 2
    ;;
esac
