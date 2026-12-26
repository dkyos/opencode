/**
 * The hub on Cloud Run. The same image runs as three services, by ROLE:
 *
 *   app       signs people in with Google and passes on to their cell, which it makes on Cloud Run
 *   admin     the pages for admins, with a sign-in of its own. One instance at most, as members.ts wants it
 *   service   what the cells, the connection gateway and Cloud Scheduler call, each with a key or token of its own that is
 *             checked here. One instance at most: it holds what running calls may cost
 *
 * `app` and `admin` have addresses of their own because what a cell answers may be made by its agent.
 */
import { agentCheck } from "@opencode/agent-connect/auth"
import { googleSignIn } from "@opencode/agent-connect/signin"
import { firestore, metadataToken, sealed } from "@opencode/agent-connect/store"
import { createRemoteJWKSet } from "jose"
import { createAdmin } from "./admin"
import { createAudit } from "./audit"
import { bucketObjects } from "./bucket"
import { createCare } from "./care"
import { createFront } from "./front"
import { identityTokens, runApi } from "./google"
import { createKeys } from "./keys"
import { createMembers } from "./members"
import { cellEnv, relayOf } from "./models"
import { runCells } from "./run-cells"
import { createService } from "./service"
import { createUsage } from "./usage"
import { createWakes } from "./wakes"

const env = (name: string) => {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}
const role = env("ROLE")
if (role !== "app" && role !== "admin" && role !== "service") throw new Error("ROLE must be app, admin or service")
/** For tests: one server that stands for all of Google. Sign-in would believe it, so never on Cloud Run. */
const fake = process.env.FAKE_GOOGLE
if (fake && process.env.K_SERVICE) throw new Error("FAKE_GOOGLE must not be set on Cloud Run")

const project = env("GOOGLE_CLOUD_PROJECT")
const token = metadataToken()
const identity = identityTokens()
const keys = await createKeys(env("HUB_SIGN_KEY"))
const store = sealed(
  firestore({ project, database: env("FIRESTORE_DATABASE"), token, host: fake }),
  Buffer.from(env("HUB_STORE_KEY"), "base64"),
)
const members = createMembers(store)
const objects = bucketObjects({ bucket: env("STATE_BUCKET"), token, host: fake })
const usage = createUsage(store)
const audit = createAudit(store)

function listen(handle: (req: Request) => Promise<Response>) {
  const server = Bun.serve({
    port: Number(process.env.PORT ?? 8080),
    hostname: fake ? "127.0.0.1" : "0.0.0.0",
    idleTimeout: 0,
    maxRequestBodySize: 64 * 1024 * 1024,
    fetch: (req) => {
      if (new URL(req.url).pathname === "/healthz") return new Response("ok")
      return handle(req).catch((err: Error) => {
        console.error(err.stack ?? String(err))
        return new Response("error", { status: 500 })
      })
    },
  })
  process.on("SIGTERM", () => void Promise.race([server.stop(), Bun.sleep(8_000)]).then(() => process.exit(0)))
  console.log(`${role} listening on :${server.port}`)
}

/** Has the connection gateway delete what it has of a person. */
async function forget(email: string) {
  const res = await fetch(`${env("CONNECT_URL")}/people`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${env("HUB_SERVICE_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`the connection gateway answered ${res.status}`)
}

/** Anybody with a Google account; the hub's own list says who may use it. */
const signIn = (url: string, days: number, note?: string) =>
  googleSignIn({
    clientId: env("LOGIN_CLIENT_ID"),
    url,
    secret: env("HUB_STORE_KEY"),
    days,
    note,
    ...(fake ? { authorize: `${fake}/authorize`, keys: createRemoteJWKSet(new URL("/google-keys", fake)) } : {}),
  })

const cells = () =>
  runCells({
    api: runApi({ project, region: env("REGION"), token, host: fake }),
    members,
    objects,
    keys,
    identity,
    image: env("CELL_IMAGE"),
    account: env("CELL_ACCOUNT"),
    cpu: process.env.CELL_CPU,
    memory: process.env.CELL_MEMORY,
    env: cellEnv({ service: env("SERVICE_URL"), admin: env("ADMIN_URL"), connect: env("CONNECT_URL") }),
  })

if (role === "app") {
  const login = signIn(env("APP_URL"), 14, "Google 계정으로 로그인해 주세요. 처음이면 관리자에게 사용 신청이 가요.")
  listen(login.wrap(createFront({ check: login.check, members, cells: cells(), keys, audit })))
}

if (role === "admin") {
  await members.recover(
    env("ADMIN_EMAILS")
      .split(",")
      .map((email) => email.trim())
      .filter(Boolean),
  )
  const made = cells()
  const care = createCare({
    members,
    cells: made,
    objects,
    audit,
    usage,
    forget,
  })
  const login = signIn(env("ADMIN_URL"), 1, "관리자의 Google 계정으로 로그인해 주세요.")
  const pages = createAdmin({ check: login.check, members, cells: made, usage, audit, care, app: env("APP_URL") })
  listen(login.wrap(pages))
}

if (role === "service") {
  const wakes = createWakes({
    store,
    members,
    keys,
    async reach(id) {
      const url = await members.placeOf(id)
      if (!url) throw new Error("it has no service")
      return { url: new URL(url), headers: { "x-serverless-authorization": `Bearer ${await identity(url)}` } }
    },
  })
  const serve = createService({
    members,
    objects,
    keys,
    serviceKey: env("HUB_SERVICE_KEY"),
    relay: relayOf({ token, file: process.env.PRICES_FILE ?? "/app/models.json", usage, audit }),
    usage,
    wakes,
    url: env("SERVICE_URL"),
  })
  const scheduler = agentCheck({
    audience: env("SERVICE_URL"),
    emails: [env("WAKE_ACCOUNT").toLowerCase()],
    ...(fake ? { keys: createRemoteJWKSet(new URL("/google-keys", fake)) } : {}),
  })
  // For the data of those who left, whose cells are gone since: this account cannot delete a service.
  const care = createCare({
    members,
    objects,
    audit,
    usage,
    forget,
    cells: {
      ready: () => undefined,
      start: () => Promise.reject(new Error("cells are not started here")),
      async stop(id, then) {
        if (await members.placeOf(id)) throw new Error("its service is still there; delete it on the admin's pages")
        await then?.()
      },
      clear: () => {},
      running: async () => [],
    },
  })
  let swept = 0
  listen(async (req) => {
    if (new URL(req.url).pathname !== "/tick" || req.method !== "POST") return serve(req)
    if (!(await scheduler(req))) return new Response("", { status: 403 })
    if (Date.now() - swept > 60 * 60_000) {
      swept = Date.now()
      await care.sweep().catch((err: Error) => console.error(`sweep: ${err.message}`))
    }
    // Shorter than the time between two calls, so that the next one is not skipped.
    return Response.json({ due: await wakes.tick(4 * 60_000) })
  })
}
