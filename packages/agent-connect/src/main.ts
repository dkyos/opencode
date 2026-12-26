/**
 * The connection gateway. The same image runs as two Cloud Run services, by ROLE:
 *
 *   admin   behind IAP: the user connects servers, grades tools and approves writes
 *   mcp     for the chat app's service account only: calls the tools
 *
 * ROLE=local runs both on this machine without sign-in, on PORT and PORT+1, with its records in DATA_DIR.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createAdminSide } from "./admin"
import { createApprovals } from "./approvals"
import { agentCheck, userCheck } from "./auth"
import { createConnections } from "./connections"
import { createLog } from "./log"
import { createAgentSide } from "./mcp"
import { firestore, metadataToken, sealed, sqlite } from "./store"

const env = (name: string) => {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}
const emails = (name: string) =>
  env(name)
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)

const role = process.env.ROLE ?? ""
const local = role === "local"
if (!local && role !== "admin" && role !== "mcp") throw new Error("ROLE must be admin, mcp or local")
if (local && process.env.K_SERVICE) throw new Error("ROLE=local has no sign-in and must not run on Cloud Run")
const port = Number(process.env.PORT ?? 8090)

function localStore() {
  const dir = process.env.DATA_DIR ?? join(import.meta.dir, "..", ".data")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, "key")
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 })
  return sealed(sqlite(join(dir, "connect.db")), Buffer.from(readFileSync(file, "utf8"), "base64"))
}
const store = local
  ? localStore()
  : sealed(
      firestore({ project: env("GOOGLE_CLOUD_PROJECT"), database: env("FIRESTORE_DATABASE"), token: metadataToken() }),
      Buffer.from(env("CONNECT_KEY"), "base64"),
    )

const parts = {
  connections: createConnections({ store, local }),
  approvals: createApprovals(store),
  log: createLog(store),
}
const admin = local ? `http://localhost:${port}` : new URL(env("ADMIN_URL")).origin

const adminSide = () =>
  createAdminSide({
    ...parts,
    origin: admin,
    check: local ? async () => "local" : userCheck({ audience: env("IAP_AUDIENCE"), emails: emails("ADMIN_EMAILS") }),
  })
const agentSide = () =>
  createAgentSide({
    ...parts,
    admin,
    check: local
      ? async () => "local"
      : agentCheck({
          audience: env("MCP_AUDIENCE"),
          emails: emails("AGENT_EMAILS"),
          platform: process.env.PLATFORM_AUTH === "1",
        }),
  })

function listen(port: number, handle: (req: Request) => Promise<Response>) {
  const server = Bun.serve({
    port,
    // Without a sign-in nobody else on the network may reach it.
    hostname: local ? "127.0.0.1" : "0.0.0.0",
    // A call may wait ten minutes for the user.
    idleTimeout: 0,
    maxRequestBodySize: 4 * 1024 * 1024,
    fetch: (req) => {
      if (new URL(req.url).pathname === "/healthz") return new Response("ok")
      return handle(req).catch((err: Error) => {
        console.error(err.stack ?? String(err))
        return new Response("error", { status: 500 })
      })
    },
  })
  process.on("SIGTERM", () => void server.stop().then(() => process.exit(0)))
}
if (role !== "mcp") listen(port, adminSide())
if (role !== "admin") listen(local ? port + 1 : port, agentSide())
console.log(local ? `admin ${admin}, mcp http://localhost:${port + 1}` : `${role} listening on :${port}`)
