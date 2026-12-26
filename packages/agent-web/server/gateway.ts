/**
 * Cloud Run entrypoint: one public port in front of a private `opencode serve`.
 *
 *   browser ──IAP──▶ gateway :$PORT ──Basic auth──▶ opencode serve 127.0.0.1:$OPENCODE_PORT
 *
 * - Re-verifies the IAP-signed JWT (x-goog-iap-jwt-assertion) and allows only ADMIN_EMAILS, so a
 *   misconfigured ingress or IAP policy cannot expose a shell-capable agent. AUTH_DISABLED=1 turns
 *   this off for local runs only.
 * - With CELL_ID it is the agent of one person behind the hub (packages/agent-hub): it then lets in only what the hub
 *   signed for this cell, and knows from it who asks.
 * - Runs opencode as its managed service (`--service`): only that mode resumes the turns a stop or crash cut off. The
 *   service keeps its random password in its own config, where the gateway reads it; it never reaches the browser.
 * - Serves the built web UI (STATIC_DIR) with an SPA fallback, and streams /api responses (SSE).
 */
import { SANDBOX_HEADERS, SANDBOX_PAGE } from "./sandbox"
import * as State from "./state"
import { autoModels, loopConfig, WEB_CONFIG } from "./loop"
import { RATE, createRate } from "./rate"
import { createProjects, PREFIX as PROJECTS } from "./projects"
import { AUTO_STEPS, createAutoSteps } from "./auto"
import { CONNECTIONS_FILE, createConnect, readConnections } from "./connect"
import { CONNECTORS, CONNECTORS_FILE, createConnectors } from "./connectors"
import { createDuties, DUTIES } from "./duties"
import { createFlows, FLOWS } from "./flows"
import { createMemory, MEMORY, memoryFile } from "./memory"
import { createSearch, SEARCH } from "./search"
import { createPush, PUSH } from "./push"
import { createStyles, styleFile, STYLES } from "./styles"
import { OpenCode } from "@opencode/client"
import { createRemoteJWKSet, importJWK, jwtVerify, type JWK } from "jose"
import { existsSync, mkdtempSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, normalize, resolve, sep } from "node:path"

const PORT = Number(process.env.PORT ?? 8080)
const OPENCODE_PORT = Number(process.env.OPENCODE_PORT ?? 4096)
const OPENCODE_BIN = process.env.OPENCODE_BIN ?? "opencode"
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(import.meta.dir, "..", "dist"))
const WORKSPACE = process.env.WORKSPACE_DIR ?? process.cwd()
const AUTH_DISABLED = process.env.AUTH_DISABLED === "1"
const IAP_AUDIENCE = process.env.IAP_AUDIENCE ?? ""
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS ?? "")
  .split(",")
  .map((email) => email.trim().toLowerCase())
  .filter(Boolean)

/** This cell of the hub, and the key the hub signs with. */
const CELL_ID = process.env.CELL_ID ?? ""
const HUB_KEY = CELL_ID ? await importJWK(JSON.parse(process.env.HUB_PUBLIC_KEY ?? "") as JWK, "EdDSA") : undefined

if (!AUTH_DISABLED && !CELL_ID && (!IAP_AUDIENCE || ADMIN_EMAILS.length === 0)) {
  console.error("IAP_AUDIENCE and ADMIN_EMAILS are required unless AUTH_DISABLED=1")
  process.exit(1)
}
if (AUTH_DISABLED) console.warn("AUTH_DISABLED=1: IAP verification is off (local use only)")

// ── opencode server ─────────────────────────────────────────────────────────
const password = await servicePassword()
const upstream = `http://127.0.0.1:${OPENCODE_PORT}`
const authorization = "Basic " + Buffer.from(`opencode:${password}`).toString("base64")
// The service runs in the home directory, so requests that name no directory are pointed at the workspace here.
const DIRECTORY = { "x-opencode-directory": encodeURIComponent(resolve(WORKSPACE)) }
// DEFAULT_MODEL ("provider/model", e.g. google-vertex/gemini-3.8-flash) becomes the server's default model.
// OPENCODE_CONFIG_CONTENT, when set, replaces the config built here.
const DEFAULT_MODEL = process.env.DEFAULT_MODEL ?? ""
// MODELS: comma-separated "provider/model" allow list for the UI's model picker; empty shows every model.
const MODELS = (process.env.MODELS ?? "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)

// The connection gateway (packages/agent-connect); without it connectors are kept here.
const CONNECT_URL = process.env.CONNECT_URL?.trim()
const auto = autoModels()
const AUTO = auto ? auto.models.map((id) => `${auto.provider}/${id}`) : []
const rate = createRate()

/** Creates the password on the first start. */
async function servicePassword() {
  const proc = Bun.spawn([OPENCODE_BIN, "service", "get", "password"], { stdout: "pipe", stderr: "inherit" })
  const text = (await new Response(proc.stdout).text()).trim()
  if ((await proc.exited) !== 0 || !text) throw new Error("could not read the opencode service password")
  return text
}

const taken = await State.taken()
const configContent =
  process.env.OPENCODE_CONFIG_CONTENT ??
  JSON.stringify({
    ...(DEFAULT_MODEL ? { model: DEFAULT_MODEL } : {}),
    // Without a choice opencode asks for one in a form, which this UI does not show: the search then waits a minute
    // and is cancelled. "random" is what the form's "Allow" picks; the user switches search off per chat.
    websearch: { provider: "random" },
    // Written by styles.ts: how replies are to be written, and what the chat can draw.
    // memory.ts: what the user agreed the agent should know.
    instructions: [styleFile(State.dataDir()), memoryFile(State.dataDir())],
    ...WEB_CONFIG,
    ...loopConfig(process.env.PLUGIN_DIR ?? join(import.meta.dir, "..", "plugin"), process.env, true),
  })
let child: Bun.Subprocess | undefined
let stopping = false
function startServer(env: Record<string, string> = {}, cwd = WORKSPACE) {
  const started = Bun.spawn([OPENCODE_BIN, "serve", "--service", "--hostname", "127.0.0.1", "--port", String(OPENCODE_PORT)], {
    cwd,
    env: {
      ...process.env,
      OPENCODE_PASSWORD: undefined,
      OPENCODE_SERVER_PASSWORD: undefined,
      OPENCODE_CONFIG_CONTENT: configContent,
      ...env,
    },
    stdout: "inherit",
    stderr: "inherit",
  })
  child = started
  void started.exited.then((code) => {
    if (stopping || child !== started) return
    console.error(`opencode serve exited (${code}); stopping gateway`)
    void State.finish("crash").finally(() => process.exit(code || 1))
  })
}

async function stopServer(signal: NodeJS.Signals = "SIGTERM") {
  const old = child
  child = undefined
  old?.kill(signal)
  await Promise.race([old?.exited, Bun.sleep(3000)])
}

/** Stops opencode so its database is closed, saves the last changes and exits. */
async function leave(reason: string, limit: number, signal?: NodeJS.Signals) {
  if (stopping) return
  stopping = true
  ready = false
  services?.flows.close()
  // What is cut off here goes on as soon as the hub can wake this again.
  const telling = tellWake().catch((err: Error) => console.error(`wake: ${err.message}`))
  setTimeout(() => process.exit(0), limit)
  await Promise.all([stopServer(signal), Promise.race([telling, Bun.sleep(2000)])])
  await State.finish(reason).catch((err) => console.error(String(err)))
  process.exit(0)
}
// Cloud Run allows 10 s after SIGTERM.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void leave("shutdown", 9000, signal))

async function waitForUpstream() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${upstream}/api/info`, { headers: { authorization } })
      if (res.ok) return
    } catch {}
    await Bun.sleep(500)
  }
  throw new Error("opencode serve did not become ready")
}

// The model catalog loads a few seconds after the server answers; hold requests until it has models
// (or 30 s pass, e.g. when no provider is configured) so a cold start never shows an empty model list.
async function waitForModels() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${upstream}/api/model?types=chat`, { headers: { authorization, ...DIRECTORY } })
      if (res.ok) {
        const body = (await res.json()) as { data?: unknown[] }
        if (body.data?.length) return body.data.length
      }
    } catch {}
    await Bun.sleep(500)
  }
  return 0
}
let ready = false
let services: { projects: Handler; search: Handler; auto: Handler; connectors: Handler; styles: Handler; memory: Handler; flows: ReturnType<typeof createFlows>; duties: ReturnType<typeof createDuties>; push: ReturnType<typeof createPush> } | undefined
type Handler = (req: Request, url: URL) => Response | Promise<Response>

/** Puts the saved workspace and sessions in place, which must come before opencode opens its database, and starts it. */
async function serve() {
  await State.restore(WORKSPACE)
  await State.claim().catch((err) => console.error(String(err)))
  const styles = createStyles(State.dataDir())
  const memory = createMemory(State.dataDir(), () => flows)
  startServer()
  const push = createPush({
    file: join(State.dataDir(), "agent-push.json"),
    client: OpenCode.make({ baseUrl: upstream, headers: { authorization } }),
    own: (session) => flows.owns(session),
  })
  const client = OpenCode.make({ baseUrl: upstream, headers: { authorization, ...DIRECTORY } })
  const connections = join(State.dataDir(), CONNECTIONS_FILE)
  const flows = createFlows({
    data: State.dataDir(),
    directory: resolve(WORKSPACE),
    client,
    connections: () => (CONNECT_URL ? readConnections(connections).map((item) => item.name) : []),
    notify: push.notify,
    limit: Number(process.env.FLOWS_DAILY_USD) || undefined,
    zone: process.env.AGENT_TIMEZONE,
    wakes: CELL_ID ? "any" : process.env.WAKE_HOURS,
  })
  services = {
    projects: createProjects(WORKSPACE),
    search: createSearch(State.dataDir()),
    auto: createAutoSteps(State.dataDir()),
    connectors: CONNECT_URL
      ? createConnect({ url: CONNECT_URL, file: connections, client }).handle
      : createConnectors({ file: join(State.dataDir(), CONNECTORS_FILE), client }),
    push,
    styles,
    memory,
    flows,
    duties: createDuties({ data: State.dataDir(), flows, notify: push.notify }),
  }
  await waitForUpstream()
  const models = await waitForModels()
  State.schedule()
  State.onHandover(() => void leave("handover", 25_000))
  void push.watch()
  flows.begin()
  ready = true
  if (CELL_ID) setInterval(() => void tellWake().catch((err: Error) => console.error(`wake: ${err.message}`)), 5_000).unref()
  console.log(`opencode ready on ${upstream} (workspace ${WORKSPACE}, ${models} chat models)`)
}

/** Tells the hub when this is to be up next, whenever that changes: it is switched off while nobody uses it. */
let told: number | null | undefined
async function tellWake(again = false) {
  if (!CELL_ID || !services) return
  const next = Math.min(services.flows.next(), services.duties.next())
  const at = Number.isFinite(next) ? next : null
  // "Now" while something runs moves on by itself; telling it once a minute is enough.
  if (!again && (at === told || (at && told && at <= Date.now() && Date.now() - told < 60_000))) return
  const res = await fetch(`${process.env.HUB_URL}/wake`, {
    method: "PUT",
    headers: { authorization: `Bearer ${process.env.STATE_ACCESS_TOKEN}` },
    body: JSON.stringify({ at }),
    signal: AbortSignal.timeout(5_000),
  })
  if (!res.ok) throw new Error(`the hub answered ${res.status}`)
  told = at
}

// Another instance still works on the state: this is a deploy, and traffic comes only once this one is ready. So prove
// that opencode runs, on an empty throwaway home, and take the state over when the first request shows traffic moved.
let standby = false
async function rehearse() {
  const home = mkdtempSync(join(tmpdir(), "agent-standby-"))
  const dirs = { XDG_DATA_HOME: "data", XDG_STATE_HOME: "state", XDG_CACHE_HOME: "cache" }
  startServer(Object.fromEntries(Object.entries(dirs).map(([name, dir]) => [name, join(home, dir)])), home)
  await waitForUpstream()
  await waitForModels()
  standby = true
  console.log("standing by until the running instance hands over")
}
let starting: Promise<void> | undefined
const fail = (err: unknown) => {
  console.error(String(err))
  process.exit(1)
}
function takeOver() {
  starting ??= (async () => {
    await stopServer()
    await State.takeOver()
    await serve()
    standby = false
  })().catch(fail)
  return starting
}
void (taken ? rehearse() : serve()).catch(fail)

// ── auth ────────────────────────────────────────────────────────────────────
const IAP_JWKS = createRemoteJWKSet(new URL("https://www.gstatic.com/iap/verify/public_key-jwk"))

/** Cloud Scheduler's account, which may only wake the app (deploy/setup-wake.sh). */
const WAKE_EMAIL = process.env.WAKE_EMAIL?.trim().toLowerCase()
const WAKE = "/agent-api/wake"

type User = { email: string; role?: string }

async function allowed(req: Request, url: URL): Promise<User | undefined> {
  if (HUB_KEY) {
    const { payload } = await jwtVerify(req.headers.get("x-agent-user") ?? "", HUB_KEY, {
      issuer: "agent-hub",
      audience: `cell:${CELL_ID}`,
      algorithms: ["EdDSA"],
    }).catch(() => ({ payload: undefined }))
    // The hub itself, for the one thing it does here.
    if (payload && (payload.role === "hub") !== (url.pathname === WAKE && req.method === "POST")) return undefined
    return payload && { email: String(payload.email), role: String(payload.role) }
  }
  if (AUTH_DISABLED) return { email: "" }
  const assertion = req.headers.get("x-goog-iap-jwt-assertion")
  if (!assertion) return undefined
  try {
    const { payload } = await jwtVerify(assertion, IAP_JWKS, {
      issuer: "https://cloud.google.com/iap",
      audience: IAP_AUDIENCE,
      algorithms: ["ES256"],
    })
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : ""
    if (url.pathname === WAKE) return req.method === "POST" && WAKE_EMAIL && email === WAKE_EMAIL ? { email } : undefined
    return ADMIN_EMAILS.includes(email) ? { email } : undefined
  } catch (err) {
    console.warn("IAP JWT verification failed:", (err as Error).message)
    return undefined
  }
}

// ── proxy ───────────────────────────────────────────────────────────────────
const HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authorization", "te", "trailer"]

// Browsers label every request with its initiator. The IAP cookie rides along on any request to this host, and the
// gateway adds the server credential, so writes from another site (or a sandboxed preview frame) must be refused.
function crossSite(req: Request) {
  if (req.method === "GET" || req.method === "HEAD") return false
  const site = req.headers.get("sec-fetch-site")
  return site !== null && site !== "same-origin" && site !== "none"
}

async function proxy(req: Request, url: URL): Promise<Response> {
  if (!ready) return new Response("starting", { status: 503, headers: { "retry-after": "2" } })
  if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
  const headers = new Headers(req.headers)
  for (const name of HOP) headers.delete(name)
  headers.delete("cookie") // IAP session cookies stay at the edge
  headers.delete("x-goog-iap-jwt-assertion")
  headers.delete("x-agent-user")
  headers.set("authorization", authorization)
  for (const [name, value] of Object.entries(DIRECTORY)) if (!headers.has(name)) headers.set(name, value)
  // Same-origin from opencode's point of view, so its cross-site guard does not apply.
  headers.delete("origin")
  headers.delete("referer")
  headers.set("host", `127.0.0.1:${OPENCODE_PORT}`)
  const res = await fetch(upstream + url.pathname + url.search, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    redirect: "manual",
    signal: req.signal,
    // @ts-expect-error Bun streams request bodies
    duplex: "half",
    decompress: false,
  })
  const out = new Headers(res.headers)
  for (const name of HOP) out.delete(name)
  if (out.get("content-type")?.startsWith("text/event-stream")) {
    out.set("cache-control", "no-cache, no-transform")
    out.set("x-accel-buffering", "no")
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out })
}

// ── static UI ───────────────────────────────────────────────────────────────
const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

function staticFile(pathname: string): Response {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "")
  let file = join(STATIC_DIR, relative)
  if (!file.startsWith(STATIC_DIR + sep) && file !== STATIC_DIR) return new Response("not found", { status: 404 })
  const isAsset = relative.startsWith("assets/")
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (isAsset) return new Response("not found", { status: 404 })
    file = join(STATIC_DIR, "index.html")
  }
  const cache = isAsset ? "public, max-age=31536000, immutable" : "no-cache"
  return new Response(Bun.file(file), { headers: { ...SECURITY_HEADERS, "cache-control": cache } })
}

// ── server ──────────────────────────────────────────────────────────────────
Bun.serve({
  port: PORT,
  // Without the IAP check nobody else on the network may reach an agent that runs commands.
  hostname: AUTH_DISABLED ? "127.0.0.1" : (process.env.HOST ?? "0.0.0.0"),
  idleTimeout: 0, // SSE streams stay open; Cloud Run's request timeout is the bound
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === "/healthz") return new Response(ready || standby ? "ok" : "starting", { status: ready || standby ? 200 : 503 })
    const user = await allowed(req, url)
    if (!user) return new Response("Forbidden", { status: 403 })
    if (standby && !stopping) await takeOver()
    const p = url.pathname
    if (p === WAKE) {
      for (let i = 0; i < 120 && !ready && !stopping; i++) await Bun.sleep(1000)
      if (!ready || !services) return new Response("starting", { status: 503 })
      // Open until the runs are over, so that Cloud Run keeps the instance. The job waits 30 minutes at most.
      await services.flows.work(25 * 60_000)
      await tellWake(true)
      return new Response("ok")
    }
    if (p === "/sandbox") return new Response(SANDBOX_PAGE, { headers: SANDBOX_HEADERS })
    if (p === "/agent.json") return Response.json({ defaultModel: DEFAULT_MODEL || null, models: MODELS.length ? MODELS : null, auto: AUTO, workspace: resolve(WORKSPACE), saving: State.saving(), user: CELL_ID ? { email: user.email, connections: `${process.env.HUB_ADMIN_URL}/connections`, ...(user.role === "admin" ? { members: process.env.HUB_ADMIN_URL } : {}) } : null })
    // What this person spent on models and may, which only the hub knows.
    if (p === "/agent-api/usage" && CELL_ID)
      return fetch(`${process.env.HUB_URL}/usage`, { headers: { authorization: `Bearer ${process.env.STATE_ACCESS_TOKEN}` } })
    if (p.startsWith("/agent-api/") && (!ready || !services))
      return new Response("starting", { status: 503, headers: { "retry-after": "2" } })
    if (p === PROJECTS || p.startsWith(`${PROJECTS}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.projects(req, url)
    }
    if (p === CONNECTORS || p.startsWith(`${CONNECTORS}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.connectors(req, url)
    }
    if (p === STYLES || p.startsWith(`${STYLES}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.styles(req, url)
    }
    if (p === MEMORY || p.startsWith(`${MEMORY}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.memory(req, url)
    }
    if (p === FLOWS || p.startsWith(`${FLOWS}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.flows.handle(req, url)
    }
    if (p === DUTIES || p.startsWith(`${DUTIES}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.duties.handle(req, url)
    }
    if (p === RATE) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return rate(req)
    }
    if (p === AUTO_STEPS) return services!.auto(req, url)
    if (p === SEARCH) return services!.search(req, url)
    if (p === PUSH || p.startsWith(`${PUSH}/`)) {
      if (crossSite(req)) return new Response("cross-site request refused", { status: 403 })
      return services!.push.handle(req, url)
    }
    if (p === "/api" || p.startsWith("/api/") || p.startsWith("/auth/") || p === "/openapi.json") return proxy(req, url)
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed", { status: 405 })
    return staticFile(p)
  },
})
console.log(`gateway listening on :${PORT} (static ${STATIC_DIR})`)
