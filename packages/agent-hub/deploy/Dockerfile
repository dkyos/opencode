# syntax=docker/dockerfile:1
# The hub; ROLE says which of its three services it is. Build context is the repository root (see deploy/cloudbuild.yaml).

FROM oven/bun:1.4.4 AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates
COPY . .
RUN bun install --frozen-lockfile
RUN bun build packages/agent-hub/src/cloud.ts --target=bun --outfile=/out/cloud.js
# The prices to go by when they cannot be read anew at a start: without one no model may be called.
RUN bun -e 'const res = await fetch("https://models.dev/api.json"); if (!res.ok) throw new Error(String(res.status)); await Bun.write("/out/models.json", JSON.stringify(await res.json()))'

FROM oven/bun:1.4.4-slim
WORKDIR /app
COPY --from=build --chown=bun:bun /out/ ./
ENV NODE_ENV=production PORT=8080 PRICES_FILE=/app/models.json
USER bun
EXPOSE 8080
CMD ["bun", "/app/cloud.js"]
