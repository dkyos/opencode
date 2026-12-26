import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { SANDBOX_HEADERS, SANDBOX_PAGE } from "./server/sandbox"
import { createProjects, PREFIX as PROJECTS } from "./server/projects"
// Uses bun:sqlite, so the package scripts run Vite with `bun --bun`.
import { OpenCode } from "@opencode/client"
import { join } from "node:path"
import { CONNECTIONS_FILE, createConnect } from "./server/connect"
import { CONNECTORS, CONNECTORS_FILE, createConnectors } from "./server/connectors"
import { AUTO_STEPS, createAutoSteps } from "./server/auto"
import { createDuties, DUTIES } from "./server/duties"
import { createFlows, FLOWS } from "./server/flows"
import { createMemory, MEMORY } from "./server/memory"
import { createSearch, SEARCH } from "./server/search"
import { createStyles, STYLES } from "./server/styles"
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
        // The gateway's own APIs. The workspace is DEV_WORKSPACE (default: cwd).
        const projects = createProjects(process.env.DEV_WORKSPACE ?? process.cwd())
        const directory = encodeURIComponent(process.env.DEV_WORKSPACE ?? process.cwd())
        const client = OpenCode.make({ baseUrl: target, headers: { authorization, "x-opencode-directory": directory } })
        const connect = process.env.CONNECT_URL?.trim()
        const connectors = connect
          ? createConnect({ url: connect, file: join(dataDir(), CONNECTIONS_FILE), client }).handle
          : createConnectors({ file: join(dataDir(), CONNECTORS_FILE), client })
        const flows = createFlows({ data: dataDir(), directory: process.env.DEV_WORKSPACE ?? process.cwd(), client })
        const duties = createDuties({ data: dataDir(), flows })
        flows.begin()
        for (const [prefix, handler] of [[FLOWS, flows.handle], [DUTIES, duties.handle], [MEMORY, createMemory(dataDir(), () => flows)], [CONNECTORS, connectors], [PROJECTS, projects], [SEARCH, createSearch(dataDir())], [AUTO_STEPS, createAutoSteps(dataDir())], [STYLES, createStyles(dataDir())]] as const)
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
