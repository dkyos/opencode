/**
 * The connection gateway. The same image runs as two Cloud Run services, by ROLE:
 *
 *   admin   the user connects servers, grades tools and approves writes. Behind IAP; with a hub behind the hub's
 *           own pages, which sign people in and pass on what they ask for
 *   mcp     for the chat app's service account only: calls the tools
 *
 * ROLE=local runs both on this machine without sign-in, on PORT and PORT+1, with its records in DATA_DIR.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { agentCheck, hubChecks, userCheck, type Check } from "./auth"
import { env, envList, serve } from "./serve"
import { servicesOf } from "./services"
import { createSides } from "./sides"
import { firestore, metadataToken, sealed, sqlite } from "./store"

const emails = (name: string) => envList(name).map((item) => item.toLowerCase())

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

/** With a hub in front, everybody has connections of their own. */
const hub = process.env.HUB_URL
  ? hubChecks({ url: env("HUB_URL"), publicKey: env("HUB_PUBLIC_KEY"), serviceKey: env("HUB_SERVICE_KEY") })
  : undefined
const admin = local && !hub ? `http://localhost:${port}` : new URL(env("ADMIN_URL")).origin

const user = (): Check => {
  if (hub) return hub.members(hub.pages)
  return local ? async () => "local" : userCheck({ audience: env("IAP_AUDIENCE"), emails: emails("ADMIN_EMAILS") })
}
const agent = (): Check => {
  if (hub) return hub.members(hub.agent)
  if (local) return async () => "local"
  return agentCheck({ audience: env("MCP_AUDIENCE"), emails: emails("AGENT_EMAILS"), platform: process.env.PLATFORM_AUTH === "1" })
}
const services = servicesOf({
  google: process.env.GOOGLE_CLIENT_ID
    ? { id: process.env.GOOGLE_CLIENT_ID, secret: env("GOOGLE_CLIENT_SECRET") }
    : undefined,
  openwiki: process.env.OPENWIKI_URL || undefined,
})
const sides = createSides({
  store,
  local,
  origin: admin,
  shared: !hub,
  hub: hub && { app: env("APP_URL"), admin: hub.admin },
  services,
})

function listen(port: number, handle: (req: Request) => Promise<Response>) {
  // Without a sign-in nobody else on the network may reach it.
  const server = serve({ port, hostname: local ? "127.0.0.1" : "0.0.0.0", maxBody: 4 * 1024 * 1024 }, handle)
  process.on("SIGTERM", () => void server.stop().then(() => process.exit(0)))
}
const adminSide = sides.admin(user())
if (role !== "mcp")
  listen(port, async (req) => {
    // Whoever comes here directly, by an old link: the pages are at the hub's address.
    if (!hub || req.method !== "GET" || req.headers.has("authorization")) return adminSide(req)
    const { pathname, search } = new URL(req.url)
    return Response.redirect(admin + (pathname === "/" ? "/connections" : pathname + search), 303)
  })
const agentSide = sides.agent(agent())
if (role !== "admin")
  listen(local ? port + 1 : port, async (req) => {
    // The hub deletes what is left of a person who is gone.
    if (!hub || req.method !== "DELETE" || new URL(req.url).pathname !== "/people") return agentSide(req)
    if (!hub.service(req)) return new Response("forbidden", { status: 403 })
    await sides.forget(((await req.json()) as { email: string }).email)
    return new Response(null, { status: 204 })
  })
console.log(local ? `admin ${admin}, mcp http://localhost:${port + 1}` : `${role} listening on :${port}`)
