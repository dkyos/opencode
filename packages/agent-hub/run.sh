#!/usr/bin/env bash
# agent-hub — run script (macOS)
#
# Usage:
#   ./run.sh runtime   build what a cell runs (opencode, gateway, plugin, UI) into .data/runtime
#   ./run.sh dev       the hub on http://localhost:8100; sign in with a link from .data/links.txt
#                      ADMIN_EMAILS names the first admins, RELAY, MODELS, AUTO_MODELS and
#                      DEFAULT_MODEL the models (src/models.ts), CELL_ENV further variables the cells get
#
# On Google Cloud: deploy/setup.sh plan shows what there would be; it changes nothing.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB="${HERE}/../agent-web"
RUNTIME="${RUNTIME_DIR:-${DATA_DIR:-${HERE}/.data}/runtime}"

case "${1:-help}" in
  runtime)
    mkdir -p "${RUNTIME}/bin" "${RUNTIME}/plugin" "${RUNTIME}/dist"
    if [[ -z "${SKIP_CLI:-}" ]]; then
      target="darwin-$([[ "$(uname -m)" == arm64 ]] && echo arm64 || echo x64)"
      (cd "${HERE}/../cli" && OPENCODE_CHANNEL=agent-web OPENCODE_TARGET="${target}" \
        bun run build --skip-web-ui --skip-install --outdir="${RUNTIME}/cli")
      cp "${RUNTIME}/cli/cli-${target}/bin/opencode" "${RUNTIME}/bin/opencode"
    fi
    (cd "${WEB}" && bun run build && cp -R dist/. "${RUNTIME}/dist/" \
      && bun build server/gateway.ts --target=bun --outfile="${RUNTIME}/gateway.js" \
      && bun build plugin/index.ts --target=bun --outfile="${RUNTIME}/plugin/index.js")
    ;;
  dev)
    cd "${HERE}" && exec bun run src/main.ts
    ;;
  *)
    grep -E '^#( |$)' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
esac
