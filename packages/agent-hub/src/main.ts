/**
 * The hub on this Mac, to develop and test with: people sign in with a link from DATA_DIR/links.txt instead of Google.
 *
 *   PORT      the app: signs in and passes on to the person's cell
 *   PORT+1    the members' page for admins
 *   PORT+2    what the cells and the connection gateway call
 *   PORT+3    the connection gateway (packages/agent-connect), where people connect their servers; its calls are on PORT+4
 */
import { sealed, sqlite } from "@opencode/agent-connect/store"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createAdmin } from "./admin"
import { localCells } from "./cells"
import { createFront, type Check } from "./front"
import { createKeys, newKey } from "./keys"
import { createMembers } from "./members"
import { createObjects } from "./objects"
import { createService, MAX_STATE } from "./service"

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

const cells = localCells({
  root: join(data, "cells"),
  runtime: process.env.RUNTIME_DIR ?? join(data, "runtime"),
  members,
  service: `http://127.0.0.1:${port + 2}`,
  open: keys.open,
  env: {
    HUB_ADMIN_URL: at(1),
    CONNECT_URL: at(4),
    // Named by the person who starts this, for the models: CELL_ENV=DEFAULT_MODEL,MODELS,…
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
const front = createFront({ check, members, cells, keys })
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
const admin = createAdmin({ check, members, cells, app: at(0) })
listen(0, app)
listen(1, async (req) => {
  const res = await admin(req)
  if (req.method === "POST") await links()
  return res
})
listen(2, createService({ members, objects: createObjects(join(data, "state")), keys, serviceKey }))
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
console.log(`app ${at(0)}, members ${at(1)}, connections ${at(3)}; sign-in links in ${join(data, "links.txt")}`)
