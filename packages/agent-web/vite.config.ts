import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { SANDBOX_HEADERS, SANDBOX_PAGE } from "./server/sandbox"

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
