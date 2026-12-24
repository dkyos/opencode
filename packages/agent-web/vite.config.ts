import { join } from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { SANDBOX_HEADERS, SANDBOX_PAGE } from "./server/sandbox"
// Uses bun:sqlite, so the package scripts run Vite with `bun --bun`.
import { createDomains, DOMAINS, HEALTH } from "./server/domains-api"
import { createProjects, PREFIX as PROJECTS } from "./server/projects"
import { dataDir } from "./server/state"

// Dev: the browser talks to Vite, which forwards API calls to a local `opencode serve`
// and adds the Basic credential, the same job the gateway does in production.
const target = process.env.OPENCODE_URL ?? "http://127.0.0.1:4096"
const password = process.env.OPENCODE_PASSWORD ?? ""
const authorization = "Basic " + Buffer.from(`opencode:${password}`).toString("base64")

export default defineConfig({
  plugins: [
    react(),
    {
      name: "artifact-sandbox",
      configureServer(server) {
        server.middlewares.use("/sandbox", (_req, res) => {
          for (const [name, value] of Object.entries(SANDBOX_HEADERS)) res.setHeader(name, value)
          res.end(SANDBOX_PAGE)
        })
        // The gateway's own APIs. The workspace is DEV_WORKSPACE (default: cwd); the domain data is DOMAIN_DATA_DIR.
        const projects = createProjects(process.env.DEV_WORKSPACE ?? process.cwd())
        const domains = createDomains({
          root: join(import.meta.dirname, "domains"),
          data: process.env.DOMAIN_DATA_DIR ?? ".",
          state: dataDir(),
        })
        for (const [prefix, handler] of [[PROJECTS, projects], [DOMAINS, domains], [HEALTH, domains]] as const)
          server.middlewares.use(prefix, async (req, res) => {
            const chunks: Buffer[] = []
            for await (const chunk of req) chunks.push(chunk as Buffer)
            const url = new URL(prefix + (req.url ?? "").replace(/^\/(?=$|\?)/, ""), "http://dev")
            const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks)
            const response = await handler(
              new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body }),
              url,
            )
            res.statusCode = response.status
            response.headers.forEach((value, name) => res.setHeader(name, value))
            res.end(Buffer.from(await response.arrayBuffer()))
          })
      },
    },
  ],
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      ["/api", "/auth", "/openapi.json"].map((path) => [
        path,
        { target, changeOrigin: true, headers: { authorization } },
      ]),
    ),
  },
  build: { outDir: "dist", sourcemap: false },
})
