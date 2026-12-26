/**
 * The hub on this Mac, to develop and test with: people sign in with a link from DATA_DIR/links.txt instead of Google.
 *
 *   PORT      the app: signs in and passes on to the person's cell
 *   PORT+1    the pages for admins, and everybody's connections
 *   PORT+2    what the cells and the connection gateway call
 *   PORT+3    the connection gateway (packages/agent-connect), reached through PORT+1; its calls are on PORT+4
 *
 * The models are set as models.ts tells; Vertex is called with gcloud's application default credentials. On Cloud Run the hub
 * is cloud.ts.
 */
import { serve } from "@opencode/agent-connect/serve"
import { sealed, sqlite } from "@opencode/agent-connect/store"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createAdmin } from "./admin"
import { createAudit } from "./audit"
import { createCare, forgetAt } from "./care"
import { localCells } from "./cells"
import { connectPages } from "./connect-pages"
import { createFront, type Check } from "./front"
import { createKeys, newKey } from "./keys"
import { createMembers } from "./members"
import { cellEnv, relayOf } from "./models"
import { createObjects } from "./objects"
import { createService, MAX_STATE } from "./service"
import { createUsage } from "./usage"
import { createWakes } from "./wakes"

if (process.env.K_SERVICE) throw new Error("this has no real sign-in and must not run on Cloud Run")
const port = Number(process.env.PORT ?? 8100)
const at = (offset: number) => `http://localhost:${port + offset}`
const data = resolve(process.env.DATA_DIR ?? join(import.meta.dir, "..", ".data"))
mkdirSync(data, { recursive: true, mode: 0o700 })

async function kept(name: string, make: () => string | Promise<string>) {
  const file = join(data, name)
  if (!existsSync(file)) writeFileSync(file, await make(), { mode: 0o600 })
  return readFileSync(file, "utf8")
}
const keys = await createKeys(await kept("sign.pem", newKey))
const serviceKey = await kept("service.key", () => randomBytes(32).toString("base64url"))
const store = sealed(
  sqlite(join(data, "hub.db")),
  Buffer.from(await kept("store.key", () => randomBytes(32).toString("base64")), "base64"),
)
const members = createMembers(store)
await members.recover(
  (process.env.ADMIN_EMAILS ?? "admin@example.com")
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean),
)

const objects = createObjects(join(data, "state"))
const usage = createUsage(store)
const audit = createAudit(store)

let gcloud: { token: Promise<string>; until: number } | undefined
const vertexToken = () => {
  if (!gcloud || gcloud.until < Date.now()) {
    const token = Bun.$`gcloud auth application-default print-access-token`
      .quiet()
      .text()
      .then((text) => text.trim())
    gcloud = { token, until: Date.now() + 5 * 60_000 }
    token.catch(() => (gcloud = undefined))
  }
  return gcloud.token
}
const relay = relayOf({
  token: process.env.VERTEX_TOKEN ? async () => process.env.VERTEX_TOKEN! : vertexToken,
  file: join(data, "models.json"),
  usage,
  audit,
})
const SERVICE = `http://127.0.0.1:${port + 2}`

const cells = localCells({
  root: join(data, "cells"),
  runtime: process.env.RUNTIME_DIR ?? join(data, "runtime"),
  members,
  open: keys.open,
  env: cellEnv({ service: SERVICE, admin: at(1), connect: at(4) }),
})

const LOGIN = "hub_login"
const check: Check = async (req) => {
  const token = new RegExp(`(?:^|; )${LOGIN}=([^;]+)`).exec(req.headers.get("cookie") ?? "")?.[1]
  return token ? keys.read("login", token) : undefined
}
const front = createFront({ check, members, cells, keys, audit })
const app = async (req: Request) => {
  const url = new URL(req.url)
  if (url.pathname !== "/login") return front(req)
  const token = url.searchParams.get("token") ?? ""
  if (!(await keys.read("login", token))) return new Response("this link is not valid", { status: 403 })
  return new Response(null, {
    status: 303,
    headers: { location: "/", "set-cookie": `${LOGIN}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` },
  })
}
/** A link for everybody, made again when somebody was added. */
async function links() {
  const lines = await Promise.all(
    (await members.list()).map(
      async (member) =>
        `${member.email} ${at(0)}/login?token=${await keys.sign("login", { email: member.email, role: member.role }, 604800)}`,
    ),
  )
  writeFileSync(join(data, "links.txt"), `${lines.join("\n")}\n`, { mode: 0o600 })
}

const listen = (offset: number, handle: (req: Request) => Promise<Response>) =>
  serve({ port: port + offset, hostname: "127.0.0.1", maxBody: offset === 2 ? MAX_STATE : 128 * 1024 * 1024 }, handle)
const care = createCare({
  members,
  cells,
  objects,
  audit,
  usage,
  forget: (email) => forgetAt(at(4), serviceKey, email),
})
const sweep = () => void care.sweep().catch((err: Error) => console.error(`sweep: ${err.message}`))
setTimeout(sweep, 60_000)
setInterval(sweep, 60 * 60_000)
const admin = createAdmin({
  check,
  members,
  cells,
  usage,
  audit,
  care,
  connect: connectPages({ url: at(3), keys }),
  app: at(0),
})
listen(0, app)
listen(1, async (req) => {
  const res = await admin(req)
  if (req.method === "POST") await links()
  return res
})
const wakes = createWakes({ store, members, keys, reach: async (id) => ({ url: await cells.start(id) }) })
// Runs go on after the tick; Cloud Scheduler calls it every five minutes instead.
setInterval(() => void wakes.tick(0).catch((err: Error) => console.error(`wakes: ${err.message}`)), 15_000)
listen(2, createService({ members, objects, keys, serviceKey, relay, usage, wakes, url: SERVICE }))
await links()

const connect = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../../agent-connect/src/main.ts")], {
  env: {
    ...process.env,
    ROLE: "local",
    PORT: String(port + 3),
    DATA_DIR: join(data, "connect"),
    HUB_URL: at(2),
    APP_URL: at(0),
    ADMIN_URL: at(1),
    HUB_PUBLIC_KEY: keys.open,
    HUB_SERVICE_KEY: serviceKey,
  },
  stdout: "inherit",
  stderr: "inherit",
})
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    connect.kill()
    void cells.close().then(() => process.exit(0))
  })
console.log(
  `app ${at(0)}, admin ${at(1)}, connections ${at(1)}/connections; sign-in links in ${join(data, "links.txt")}`,
)
