/**
 * Connectors: remote MCP servers the user added, kept across restarts, with OAuth sign-in in the browser.
 *
 *   GET  /agent-api/connectors                  the servers with their state, and the redirect address
 *   POST /agent-api/connectors                  { name, url, token?, clientID?, clientSecret?, scope? }
 *   POST /agent-api/connectors/:name/:action    login, enable, disable, remove
 *   GET  /agent-api/connectors/callback         where a sign-in sends the browser back to
 *
 * The servers are in one file in opencode's data directory, which server/state.ts carries across Cloud Run instances.
 * plugin/connectors.ts gives them to opencode in every project. opencode runs the OAuth itself (discovery, client
 * registration, PKCE, refresh) and keeps the tokens in its database. It waits for the browser on its own loopback
 * address, which a remote browser cannot reach, so the callback here hands the address the browser came to over to it.
 *
 * Tokens and client secrets are never sent to the browser. They are readable to whoever can read the data directory,
 * the agent's shell included, like opencode's own credentials.
 */
import type { OpenCodeClient } from "@opencode/client"
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"

export const CONNECTORS = "/agent-api/connectors"
const CALLBACK = `${CONNECTORS}/callback`
export const CONNECTORS_FILE = "agent-connectors.json"

type OAuth = {
  client_id?: string
  client_secret?: string
  scope?: string
  redirect_uri?: string
  callback_port?: number
}
export type Saved = {
  type: "remote"
  url: string
  headers?: Record<string, string>
  oauth: false | OAuth
  disabled?: boolean
}
export type Connector = {
  name: string
  title?: string
  url?: string
  status: "connected" | "pending" | "disabled" | "failed" | "needs_auth"
  error?: string
  /** Added here, so it can be changed here; others come from opencode's config. */
  saved: boolean
  /** Signs in with OAuth instead of a fixed token. */
  oauth: boolean
}

export const readConnectors = (file: string): Record<string, Saved> =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { servers: Record<string, Saved> }).servers : {}

export function createConnectors(options: { file: string; client: OpenCodeClient }) {
  const { client, file } = options
  /** Sign-ins whose browser is away, by OAuth state. A restart forgets them, as opencode forgets the attempts. */
  const pending = new Map<string, { name: string; integrationID: string; attemptID: string }>()
  const failures = new Map<string, string>()

  function save(servers: Record<string, Saved>) {
    const part = `${file}.part`
    writeFileSync(part, JSON.stringify({ servers }, null, 2), { mode: 0o600 })
    chmodSync(part, 0o600)
    renameSync(part, file)
  }

  const running = async () => (await client.mcp.list()).data

  async function list(): Promise<Connector[]> {
    const servers = readConnectors(file)
    const live = new Map((await running()).map((server) => [server.name, server]))
    return [...new Set([...Object.keys(servers), ...live.keys()])].toSorted().map((name) => {
      const saved = servers[name]
      const server = live.get(name)
      const status = saved?.disabled
        ? ({ status: "disabled" } as const)
        : (server?.status ?? ({ status: "pending" } as const))
      // The reason a server asks for a sign-in is always the same; the reason the last one failed is not.
      const error = status.status === "needs_auth" ? failures.get(name) : "error" in status ? status.error : undefined
      return {
        name,
        title: server?.title,
        url: saved?.url,
        status: status.status,
        error,
        saved: saved !== undefined,
        oauth: Boolean(saved?.oauth),
      }
    })
  }

  /** The server once opencode has taken it over from the file. */
  async function registered(name: string) {
    for (let i = 0; i < 20; i++) {
      const server = (await running()).find((item) => item.name === name)
      if (server) return server
      await Bun.sleep(500)
    }
    return undefined
  }

  async function login(name: string, origin: string) {
    const servers = readConnectors(file)
    const saved = servers[name]!
    if (!saved.oauth) return fail(400, "토큰으로 연결하는 커넥터예요.")
    const redirect = origin + CALLBACK
    if (saved.oauth.redirect_uri !== redirect) {
      // The app is open at another address than when the server was added.
      saved.oauth = { ...saved.oauth, ...redirectTo(origin) }
      save(servers)
      await Bun.sleep(1500)
    }
    // One that was left halfway would keep listening.
    for (const [key, item] of pending) {
      if (item.name !== name) continue
      pending.delete(key)
      await client.integration.oauth.cancel(item).catch(() => {})
    }
    const integrationID = (await registered(name))?.integrationID
    if (!integrationID) return fail(503, "커넥터를 아직 불러오는 중이에요. 잠시 뒤에 다시 시도해 주세요.")
    const { data: attempt } = await client.integration.oauth.connect({ integrationID, methodID: integrationID })
    const url = new URL(attempt.url)
    const state = url.searchParams.get("state")
    // The address comes from the server being added: never send the browser to javascript: and the like.
    if (!state || !allowed(url) || url.searchParams.get("redirect_uri") !== redirect) {
      await client.integration.oauth.cancel({ integrationID, attemptID: attempt.attemptID }).catch(() => {})
      return fail(502, "로그인 주소를 만들지 못했어요. 잠시 뒤에 다시 시도해 주세요.")
    }
    failures.delete(name)
    pending.set(state, { name, integrationID, attemptID: attempt.attemptID })
    return Response.json({ url: url.href })
  }

  async function callback(url: URL) {
    const state = url.searchParams.get("state") ?? ""
    const login = pending.get(state)
    if (!login) return back()
    pending.delete(state)
    const { name, integrationID, attemptID } = login
    try {
      await client.integration.oauth.complete({ integrationID, attemptID, code: url.href })
      for (let i = 0; i < 60; i++) {
        const { data } = await client.integration.oauth.status({ integrationID, attemptID })
        if (data.status === "complete") return back(name)
        if (data.status === "failed") throw new Error(data.message)
        if (data.status === "expired") throw new Error("시간이 지나 로그인이 취소됐어요.")
        await Bun.sleep(500)
      }
      throw new Error("로그인 서버가 응답하지 않아요.")
    } catch (err) {
      failures.set(name, messageOf(err))
      return back(name)
    }
  }

  async function add(input: Record<string, unknown>, origin: string) {
    const text = (key: string) => (typeof input[key] === "string" ? input[key].trim() : "")
    const name = text("name")
    const url = URL.parse(text("url"))
    if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(name) || name === "callback")
      return fail(400, "이름은 영문, 숫자, -, _로 41자까지 쓸 수 있어요.")
    if (!url || !allowed(url)) return fail(400, "https로 시작하는 주소를 넣어 주세요.")
    const servers = readConnectors(file)
    if (name in servers || (await running()).some((server) => server.name === name))
      return fail(409, "같은 이름의 커넥터가 이미 있어요.")
    const token = text("token")
    if (/[\r\n]/.test(token)) return fail(400, "토큰 형식이 올바르지 않아요.")
    const oauth = Object.fromEntries(
      [
        ["client_id", text("clientID")],
        ["client_secret", text("clientSecret")],
        ["scope", text("scope")],
      ].filter(([, value]) => value),
    )
    save({
      ...servers,
      [name]: {
        type: "remote",
        url: url.href,
        ...(token
          ? { headers: { authorization: `Bearer ${token}` }, oauth: false }
          : { oauth: { ...oauth, ...redirectTo(origin) } }),
      },
    })
    await registered(name)
    return Response.json({ ok: true })
  }

  async function remove(name: string) {
    const servers = readConnectors(file)
    const integrationID = (await running()).find((server) => server.name === name)?.integrationID
    // Its sign-in goes with it: nothing in the app would show that the tokens are still there.
    if (integrationID) {
      const credentials = await client.credential.list()
      await Promise.all(
        credentials
          .filter((item) => item.integrationID === integrationID)
          .map((item) => client.credential.remove({ credentialID: item.id })),
      )
    }
    delete servers[name]
    failures.delete(name)
    save(servers)
    // Added again before opencode noticed, it would go on with the old connection.
    for (let i = 0; i < 20 && (await running()).some((server) => server.name === name); i++) await Bun.sleep(250)
    return Response.json({ ok: true })
  }

  function enable(name: string, on: boolean) {
    const servers = readConnectors(file)
    const { disabled: _, ...saved } = servers[name]!
    save({ ...servers, [name]: on ? saved : { ...saved, disabled: true } })
    return Response.json({ ok: true })
  }

  async function route(req: Request, url: URL): Promise<Response> {
    if (req.method === "GET" && url.pathname === CALLBACK) return callback(url)
    if (req.method === "GET" && url.pathname === CONNECTORS)
      return Response.json({ connectors: await list() }, { headers: { "cache-control": "no-store" } })
    if (req.method !== "POST") return fail(405, "지원하지 않는 요청이에요.")
    // Browsers name the page's address on every POST; behind the proxy the request's own URL is another one.
    const origin = URL.parse(req.headers.get("origin") ?? "")
    if (!origin || !allowed(origin)) return fail(400, "앱에서 다시 시도해 주세요.")
    if (url.pathname === CONNECTORS) return add(Object(await req.json().catch(() => undefined)), origin.origin)
    const [name = "", action] = url.pathname
      .slice(CONNECTORS.length + 1)
      .split("/")
      .map(decodeURIComponent)
    if (!Object.hasOwn(readConnectors(file), name)) return fail(404, "없는 커넥터예요.")
    if (action === "login") return login(name, origin.origin)
    if (action === "remove") return remove(name)
    if (action === "enable" || action === "disable") return enable(name, action === "enable")
    return fail(404, "없는 주소예요.")
  }

  return (req: Request, url: URL) =>
    route(req, url).catch((err) => {
      console.error(`connectors: ${messageOf(err)}`)
      return fail(502, messageOf(err))
    })
}

/** opencode listens on the port the address names, which in development is this server's own, unless told another. */
const redirectTo = (origin: string): OAuth => ({
  redirect_uri: origin + CALLBACK,
  callback_port: new URL(origin).port ? 19_876 : undefined,
})

const fail = (status: number, error: string) => Response.json({ error }, { status })

/** Back to the app, which opens the connector settings. */
const back = (name = "") =>
  new Response(null, {
    status: 303,
    headers: { location: `/?connector=${encodeURIComponent(name)}`, "cache-control": "no-store" },
  })

const messageOf = (err: unknown) => {
  const { message } = Object(err) as { message?: unknown }
  return typeof message === "string" && message ? message : "알 수 없는 오류예요."
}

/** https, or this machine for development. */
const allowed = (url: URL) =>
  url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
