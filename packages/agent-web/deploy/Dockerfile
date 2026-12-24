# syntax=docker/dockerfile:1
# Cloud Run image for agent-web: the opencode server binary + the web UI + the gateway.
# Build context is the repository root (see deploy/cloudbuild.yaml).

FROM oven/bun:1.4.4 AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY . .
RUN bun install --frozen-lockfile
# Headless opencode server binary (no Rune Web UI embedded; agent-web serves its own UI).
RUN cd packages/cli && OPENCODE_CHANNEL=agent-web OPENCODE_TARGET=linux-x64 bun run build --skip-web-ui --skip-install --outdir=/out \
 && /out/cli-linux-x64/bin/opencode --version
RUN cd packages/agent-web && bun run build \
 && bun build server/gateway.ts --target=bun --outfile=/out/gateway.js \
 && for pack in domains/*/; do \
      bun build "${pack}mcp.ts" --target=bun --outfile="/out/${pack}mcp.js" && cp "${pack}SKILL.md" "${pack}pack.json" "/out/${pack}" || exit 1; \
    done

FROM oven/bun:1.4.4-slim AS runtime
# Tools the agent uses inside its workspace.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates curl openssh-client ripgrep jq python3 procps less \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/cli-linux-x64/bin/opencode /usr/local/bin/opencode
COPY --from=build /src/packages/agent-web/dist ./dist
COPY --from=build /out/gateway.js ./gateway.js
# Domain packs; the gateway fetches their data from the state bucket at start.
COPY --from=build /out/domains ./domains

ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist \
    DOMAINS_DIR=/app/domains \
    WORKSPACE_DIR=/workspace \
    HOME=/home/agent \
    XDG_DATA_HOME=/home/agent/.local/share \
    XDG_CONFIG_HOME=/home/agent/.config \
    XDG_STATE_HOME=/home/agent/.local/state \
    XDG_CACHE_HOME=/home/agent/.cache \
    OPENCODE_DISABLE_AUTOUPDATE=1

RUN useradd -m -d /home/agent -s /bin/bash agent \
 && mkdir -p /workspace && chown -R agent:agent /workspace /home/agent /app
USER agent
RUN git config --global init.defaultBranch main \
 && git config --global user.name "agent" \
 && git config --global user.email "agent@localhost"
EXPOSE 8080
CMD ["bun", "/app/gateway.js"]
