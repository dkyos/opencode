import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { SANDBOX_HEADERS, SANDBOX_PAGE } from "./server/sandbox"
import { createProjects, PREFIX as PROJECTS } from "./server/projects"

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
        // Projects API, the same handler the gateway mounts; the workspace is DEV_WORKSPACE (default: cwd).
        const projects = createProjects(process.env.DEV_WORKSPACE ?? process.cwd())
        server.middlewares.use(PROJECTS, async (req, res) => {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(chunk as Buffer)
          const url = new URL(PROJECTS + (req.url === "/" ? "" : req.url ?? ""), "http://dev")
          const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks)
          const response = await projects(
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
