#!/usr/bin/env bash
# agent-web — run script
#
# Usage:
#   ./run.sh server       local opencode server from source on :4096 (password from OPENCODE_PASSWORD, default "dev")
#   ./run.sh dev          Vite dev server on :5173, proxying /api to the local server
#   ./run.sh build        build the UI (dist/)
#   ./run.sh typecheck    tsc --noEmit
#   ./run.sh deploy       Cloud Build from local source → Cloud Run (needs deploy/config.env)
#   ./run.sh cli          build the CLI for this machine and install it as `agent` in ~/.local/bin
#                         (own dirs ~/.config/agent, ~/.local/share/agent…, so it does not touch opencode)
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
    export DEFAULT_MODEL="${DEFAULT_MODEL:-google-vertex/auto}"
    OPENCODE_CONFIG_CONTENT="${OPENCODE_CONFIG_CONTENT:-$(bun "${HERE}/server/loop.ts")}"
    export OPENCODE_CONFIG_CONTENT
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
      --substitutions="^;^_WAKE_HOURS=${WAKE_HOURS:-};_ADMIN_EMAILS=${ADMIN_EMAILS};_REGION=${REGION:-asia-northeast1};_CONNECT_URL=${AGENT_CONNECT_URL:-}" --project="${P}" .
    ;;
  cli)
    case "$(uname -s)-$(uname -m)" in
      Darwin-arm64) target=darwin-arm64 ;;
      Darwin-x86_64) target=darwin-x64 ;;
      Linux-aarch64) target=linux-arm64 ;;
      Linux-x86_64) target=linux-x64 ;;
      *) echo "✗ unsupported platform: $(uname -sm)" >&2; exit 2 ;;
    esac
    (cd "${ROOT}/packages/cli" && OPENCODE_CHANNEL=agent OPENCODE_TARGET="${target}" \
      bun run build --skip-web-ui --skip-install --outdir=dist/agent)
    lib="${HOME}/.local/lib/agent" bin="${HOME}/.local/bin"
    mkdir -p "${lib}" "${bin}"
    install -m 755 "${ROOT}/packages/cli/dist/agent/cli-${target}/bin/opencode" "${lib}/agent.new"
    mv -f "${lib}/agent.new" "${lib}/agent"
    # The same plugin as the web app. Coding tasks run long, so no step limit here and a larger budget.
    (cd "${HERE}" && bun build plugin/index.ts --target=bun --outfile="${lib}/plugin/index.js" >/dev/null)
    (unset DEFAULT_MODEL CONNECT_URL; AGENT_STEPS="${AGENT_CLI_STEPS:-0}" AGENT_BUDGET_USD="${AGENT_CLI_BUDGET_USD:-5}" \
      bun "${HERE}/server/loop.ts" "${lib}/plugin") > "${lib}/config.json"
    project="${PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
    cat > "${bin}/agent" <<SH
#!/bin/sh
# agent: opencode fork CLI (installed by packages/agent-web/run.sh cli)
export OPENCODE_APP_NAME=agent
export GOOGLE_CLOUD_PROJECT="\${GOOGLE_CLOUD_PROJECT:-${project}}"
export GOOGLE_VERTEX_LOCATION="\${GOOGLE_VERTEX_LOCATION:-global}"
export OPENCODE_CONFIG_CONTENT="\${OPENCODE_CONFIG_CONTENT:-\$(cat "${lib}/config.json")}"
exec "${lib}/agent" "\$@"
SH
    chmod 755 "${bin}/agent"
    conf="${HOME}/.config/agent"
    mkdir -p "${conf}"
    [[ -f "${conf}/opencode.json" ]] || cat > "${conf}/opencode.json" <<JSON
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "${DEFAULT_MODEL:-google-vertex/auto}",
  "update": "disable"
}
JSON
    "${bin}/agent" --version
    echo "✓ installed ${bin}/agent (config ${conf})"
    ;;
  -h|--help|help)
    grep -E '^#( |$)' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "✗ unknown command: ${cmd}  (./run.sh help)" >&2
    exit 2
    ;;
esac
