# syntax=docker/dockerfile:1
# One image for both services of the connection gateway; ROLE says which one it is.
# Build context is the repository root (see deploy/cloudbuild.yaml).

FROM oven/bun:1.4.4 AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY . .
RUN bun install --frozen-lockfile
RUN bun build packages/agent-connect/src/main.ts --target=bun --outfile=/out/main.js

FROM oven/bun:1.4.4-slim
WORKDIR /app
COPY --from=build /out/main.js ./main.js
ENV NODE_ENV=production PORT=8080
USER bun
EXPOSE 8080
CMD ["bun", "/app/main.js"]
