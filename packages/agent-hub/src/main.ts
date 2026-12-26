/**
 * The hub on this Mac, to develop and test with: people sign in with a link from DATA_DIR/links.txt instead of Google.
 *
 *   PORT      the app: signs in and passes on to the person's cell
 *   PORT+1    the pages for admins
 *   PORT+2    what the cells and the connection gateway call
 *   PORT+3    the connection gateway (packages/agent-connect), where people connect their servers; its calls are on PORT+4
 *
 * RELAY names the model services, as {"google-vertex":{"kind":"vertex","project":"…"}} or {"name":{"kind":"openai",
 * "url":"…/v1","key":"NAME_OF_ENV","name":"…","models":{"id":{"name":"…","cost":{"input":1,"output":2}}}}}, and MODELS the
 * "provider/model" people may use: every one with a price when it is empty. Vertex is called with gcloud's application
 * default credentials.
 */
import { sealed, sqlite } from "@opencode/agent-connect/store"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createAdmin } from "./admin"
import { createAudit } from "./audit"
import { createCare } from "./care"
import { localCells } from "./cells"
import { createFront, type Check } from "./front"
import { createKeys, newKey } from "./keys"
import { createMembers } from "./members"
import { createObjects } from "./objects"
import { createPrices, type Price } from "./prices"
import { createRelay, type Provider } from "./relay"
import { createService, MAX_STATE } from "./service"
import { createUsage } from "./usage"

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

type Named =
  | { kind: "vertex"; project: string; location?: string; url?: string }
  | { kind: "openai"; url: string; key?: string; name?: string; models: Record<string, { name?: string; cost: Price }> }
const relayed = JSON.parse(process.env.RELAY || "{}") as Record<string, Named>
const list = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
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
const providers = Object.fromEntries(
  Object.entries(relayed).map(([id, item]): [string, Provider] => [
    id,
    item.kind === "vertex"
      ? {
          ...item,
          location: item.location ?? "global",
          token: process.env.VERTEX_TOKEN ? async () => process.env.VERTEX_TOKEN! : vertexToken,
        }
      : { ...item, token: async () => (item.key ? (process.env[item.key] ?? "") : "") },
  ]),
)
const auto = process.env.AUTO_MODELS ?? ""
const relay = createRelay({
  providers,
  models: list("MODELS").length
    ? [
        ...new Set([
          ...list("MODELS"),
          ...(auto
            ? auto
                .slice(auto.indexOf("/") + 1)
                .split(",")
                .map((id) => `${auto.split("/")[0]}/${id.trim()}`)
            : []),
        ]),
      ]
    : [],
  prices: createPrices({
    file: join(data, "models.json"),
    own: Object.fromEntries(
      Object.entries(relayed).flatMap(([id, item]) =>
        item.kind === "openai"
          ? [[id, Object.fromEntries(Object.entries(item.models).map(([name, model]) => [name, model.cost]))]]
          : [],
      ),
    ),
  }),
  usage,
  audit,
})
const SERVICE = `http://127.0.0.1:${port + 2}`
/** The same services as opencode is to know them: at the hub, with the cell's key. */
const models = Object.fromEntries(
  Object.entries(relayed).map(([id, item]) => {
    const [baseURL, key] = [`${SERVICE}/models/${id}`, "{env:STATE_ACCESS_TOKEN}"]
    if (item.kind === "vertex")
      return [id, { settings: { baseURL, accessToken: key, project: "hub", location: "global" } }]
    return [
      id,
      {
        name: item.name ?? id,
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL, apiKey: key },
        models: item.models,
      },
    ]
  }),
)

const cells = localCells({
  root: join(data, "cells"),
  runtime: process.env.RUNTIME_DIR ?? join(data, "runtime"),
  members,
  service: SERVICE,
  open: keys.open,
  env: {
    HUB_ADMIN_URL: at(1),
    CONNECT_URL: at(4),
    HUB_MODELS: JSON.stringify(models),
    AUTO_MODELS: auto,
    MODELS: process.env.MODELS ?? "",
    DEFAULT_MODEL: process.env.DEFAULT_MODEL ?? "",
    // Further ones, named by the person who starts this.
    ...Object.fromEntries(
      (process.env.CELL_ENV ?? "")
        .split(",")
        .flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])),
    ),
  },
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

function listen(offset: number, handle: (req: Request) => Promise<Response>) {
  Bun.serve({
    port: port + offset,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    maxRequestBodySize: offset === 2 ? MAX_STATE : 128 * 1024 * 1024,
    fetch: (req) =>
      handle(req).catch((err: Error) => {
        console.error(err.stack ?? String(err))
        return new Response("error", { status: 500 })
      }),
  })
}
const care = createCare({
  members,
  cells,
  objects,
  audit,
  usage,
  async forget(email) {
    const res = await fetch(`${at(4)}/people`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`the connection gateway answered ${res.status}`)
  },
})
const sweep = () => void care.sweep().catch((err: Error) => console.error(`sweep: ${err.message}`))
setTimeout(sweep, 60_000)
setInterval(sweep, 60 * 60_000)
const admin = createAdmin({ check, members, cells, usage, audit, care, app: at(0) })
listen(0, app)
listen(1, async (req) => {
  const res = await admin(req)
  if (req.method === "POST") await links()
  return res
})
listen(2, createService({ members, objects, keys, serviceKey, relay, usage }))
await links()

const connect = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../../agent-connect/src/main.ts")], {
  env: {
    ...process.env,
    ROLE: "local",
    PORT: String(port + 3),
    DATA_DIR: join(data, "connect"),
    HUB_URL: at(2),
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
console.log(`app ${at(0)}, admin ${at(1)}, connections ${at(3)}; sign-in links in ${join(data, "links.txt")}`)
