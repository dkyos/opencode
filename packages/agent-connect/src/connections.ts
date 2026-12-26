/**
 * The servers the user connected, with their sign-ins. Collections:
 *
 *   connections   what the server is and how its tools are graded
 *   catalogs      its tools as last seen
 *   secrets       its token, or its OAuth registration and tokens
 *   logins        sign-ins whose browser is away, by a hash of the OAuth state
 *   locks         one refresh at a time over both services, as a refresh token often works only once
 */
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client"
import { randomBytes } from "node:crypto"
import { guarded, reachable } from "./net"
import { digest, isBroker, suggest, toolHash, type Grade, type Rules, type Tool } from "./policy"
import { lasting, type Service } from "./services"
import type { Store } from "./store"

export type Connection = Rules & {
  name: string
  title: string
  url: string
  auth: "oauth" | "token" | "none"
  disabled: boolean
  created: number
  /** Connected from the list of services, which has its app and scope. */
  service?: string
}
type Secret = {
  token?: string
  /** Made by hand for a server without dynamic registration. */
  client?: { client_id: string; client_secret?: string }
  scope?: string
  redirect?: string
  registration?: StoredOAuthClientInformation
  tokens?: StoredOAuthTokens
  verifier?: string
  discovery?: OAuthDiscoveryState
}
export type NewConnection = {
  name: string
  title?: string
  url: string
  token?: string
  oauth?: boolean
  clientID?: string
  clientSecret?: string
  scope?: string
  readOnly?: boolean
  broker?: boolean
}

/** Shown to the user as it is. */
export class Refused extends Error {}
export class NeedsLogin extends Error {
  constructor() {
    super("이 연결은 다시 로그인해야 해요.")
  }
}

const CALL_TIMEOUT = 5 * 60_000
const LOGIN_TIME = 10 * 60_000
const NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/

export type Connections = ReturnType<typeof createConnections>

export function createConnections(options: { store: Store; local?: boolean; services?: Service[] }) {
  const { store, local, services = [] } = options
  const fetcher = guarded(local)

  const get = async (name: string) =>
    NAME.test(name) ? (await store.get<Connection>("connections", name))?.data : undefined
  const list = async () => (await store.list<Connection>("connections")).map((item) => item.data)

  /** Changes a record as it is now, however often another change comes in between. */
  async function edit<T>(collection: string, id: string, change: (data: T) => T) {
    for (let i = 0; i < 8; i++) {
      const found = await store.get<T>(collection, id)
      if (!found) throw new Refused("없는 연결이에요.")
      const next = change(found.data)
      if (await store.put(collection, id, next, { version: found.version })) return next
    }
    throw new Error(`${collection}/${id} keeps changing`)
  }
  const update = (name: string, change: (connection: Connection) => Connection) =>
    edit<Connection>("connections", name, change)

  async function add(input: NewConnection, service?: string) {
    const name = input.name.trim().toLowerCase()
    const url = URL.parse(input.url.trim())
    if (!NAME.test(name)) throw new Refused("이름은 영문 소문자, 숫자, -, _로 41자까지 쓸 수 있어요.")
    if (!url || !reachable(url, local)) throw new Refused("https로 시작하는 공개 주소를 넣어 주세요.")
    const token = input.token?.trim()
    if (token && /[^\x21-\x7e]/.test(token)) throw new Refused("토큰 형식이 올바르지 않아요.")
    const broker = Boolean(input.broker) || isBroker(`${name} ${input.title ?? ""} ${url.host}`)
    const connection: Connection = {
      name,
      title: input.title?.trim() || name,
      url: url.href,
      auth: token ? "token" : input.oauth ? "oauth" : "none",
      readOnly: Boolean(input.readOnly) || broker,
      broker,
      disabled: false,
      created: Date.now(),
      tools: {},
      ...(service ? { service } : {}),
    }
    if (await store.get("connections", name)) throw new Refused("같은 이름의 연결이 이미 있어요.")
    const client_id = input.clientID?.trim()
    const client_secret = input.clientSecret?.trim()
    const secret: Secret = {
      ...(token ? { token } : {}),
      ...(client_id ? { client: { client_id, ...(client_secret ? { client_secret } : {}) } } : {}),
      ...(input.scope?.trim() ? { scope: input.scope.trim() } : {}),
    }
    await store.put("secrets", name, secret)
    if (!(await store.put("connections", name, connection, { version: null })))
      throw new Refused("같은 이름의 연결이 이미 있어요.")
    return connection
  }

  /** One of the list. A sign-in that was not finished goes on with the connection it made. */
  async function addService(id: string) {
    const service = services.find((item) => item.id === id && !item.missing)
    if (!service) throw new Refused("아직 쓸 수 없는 서비스예요.")
    const found = await get(id)
    if (found && found.service !== id) throw new Refused("같은 이름의 연결이 이미 있어요.")
    if (found) return found
    return add({ name: id, title: service.title, url: service.url, oauth: true, readOnly: service.readOnly }, id)
  }

  const serviceOf = (connection: Connection) => services.find((item) => item.id === connection.service)

  /** Whether the user has yet to sign in. */
  const waits = async (connection: Connection) =>
    connection.auth === "oauth" && !(await store.get<Secret>("secrets", connection.name))?.data.tokens

  /** The connection goes first: without it nothing uses the rest. */
  async function remove(name: string) {
    for (const collection of ["connections", "secrets", "catalogs", "locks"]) await store.remove(collection, name)
  }

  // ── sign-in ───────────────────────────────────────────────────────────────

  /** `login` is given while the user signs in; without it a server that asks for one ends in NeedsLogin. */
  async function provider(
    { name, service: id }: Connection,
    login?: { redirect: string; state: string; open: (url: URL) => void },
  ): Promise<OAuthClientProvider> {
    const found = await store.get<Secret>("secrets", name)
    if (!found) throw new Refused("없는 연결이에요.")
    const service = services.find((item) => item.id === id)
    const app = service?.client
    if (id && (!service || service.missing)) throw new Refused("관리자가 이 서비스의 앱을 등록해야 해요.")
    let secret = found.data
    const save = async (part: Partial<Secret>) => {
      secret = await edit<Secret>("secrets", name, (data) => ({ ...data, ...part }))
    }
    const redirect = login?.redirect ?? secret.redirect
    return {
      redirectUrl: redirect,
      clientMetadata: {
        client_name: "agent-connect",
        redirect_uris: redirect ? [redirect] : [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: secret.client?.client_secret ? "client_secret_post" : "none",
      },
      ...(login ? { state: () => login.state } : {}),
      clientInformation: () => app ?? secret.client ?? secret.registration,
      // The operator's app stays out of people's records, and goes to no other issuer.
      saveClientInformation: (registration) => {
        if (app) throw new Refused("등록한 앱과 다른 곳에서 로그인하려고 해요.")
        return save({ registration })
      },
      tokens: () => secret.tokens,
      saveTokens: (tokens) => save({ tokens }),
      redirectToAuthorization(url) {
        if (!login) throw new NeedsLogin()
        login.open(lasting(url))
      },
      saveCodeVerifier: (verifier) => save({ verifier }),
      codeVerifier: () => secret.verifier ?? "",
      saveDiscoveryState: (discovery) => save({ discovery }),
      discoveryState: () => secret.discovery,
      async invalidateCredentials(scope) {
        if (!login && (scope === "all" || scope === "client")) throw new NeedsLogin()
        if (scope === "all" || scope === "client") await save({ registration: undefined, tokens: undefined })
        if (scope === "tokens") await save({ tokens: undefined })
        if (scope === "verifier") await save({ verifier: undefined })
        if (scope === "discovery") await save({ discovery: undefined })
      },
    }
  }

  /** What was asked for by hand or by the list. The SDK would ask for all the server has when it is not told. */
  const scopeOf = async (connection: Connection) =>
    serviceOf(connection)?.scope ?? (await store.get<Secret>("secrets", connection.name))?.data.scope

  /** The address where the user signs in. */
  async function login(name: string, redirect: string) {
    const connection = await get(name)
    if (!connection) throw new Refused("없는 연결이에요.")
    if (connection.auth !== "oauth") throw new Refused("로그인을 쓰지 않는 연결이에요.")
    // A registration is made for one redirect address.
    await edit<Secret>("secrets", name, (secret) => ({
      ...secret,
      redirect,
      ...(secret.redirect === redirect ? {} : { registration: undefined }),
      discovery: undefined,
    }))
    const state = randomBytes(32).toString("base64url")
    let address: URL | undefined
    await auth(await provider(connection, { redirect, state, open: (url) => void (address = url) }), {
      serverUrl: connection.url,
      scope: await scopeOf(connection),
      fetchFn: fetcher,
      forceReauthorization: true,
    })
    if (!address || !reachable(address, local)) throw new Refused("로그인 주소를 만들지 못했어요.")
    const expires = Date.now() + LOGIN_TIME
    await store.put("logins", digest(state), { name, expires }, { version: null, expires })
    return address
  }

  /** Ends a sign-in with what the browser came back with, and answers with the name of its connection. */
  async function finish(params: URLSearchParams) {
    const id = digest(params.get("state") ?? "")
    const found = await store.get<{ name: string; expires: number }>("logins", id)
    if (!found || found.data.expires < Date.now()) throw new Refused("시간이 지났거나 이미 끝난 로그인이에요.")
    await store.remove("logins", id)
    const { name } = found.data
    const connection = await get(name)
    const authorizationCode = params.get("code")
    if (!connection || !authorizationCode)
      throw new Refused(`로그인하지 못했어요: ${params.get("error_description") ?? params.get("error") ?? "취소됨"}`)
    const secret = (await store.get<Secret>("secrets", name))?.data
    const signIn = await provider(connection, { redirect: secret?.redirect ?? "", state: "", open: () => {} })
    const result = await auth(signIn, {
      serverUrl: connection.url,
      authorizationCode,
      scope: await scopeOf(connection),
      iss: params.get("iss") ?? undefined,
      fetchFn: fetcher,
    })
    if (result !== "AUTHORIZED") throw new Refused("로그인하지 못했어요. 다시 시도해 주세요.")
    // The page shows it when the tools cannot be had; the sign-in is good all the same.
    await gradeReads(connection).catch((err: Error) => console.error(`${name}: ${err.message}`))
    return name
  }

  /** Lets the known reads of a service run. What the user decided stays, and a tool that changed waits for them. */
  async function gradeReads(connection: Connection) {
    const reads = serviceOf(connection)?.reads ?? []
    if (!reads.length) return
    const known = (await tools(connection)).filter(
      (tool) => reads.includes(tool.name) && suggest(tool) === "read" && !Object.hasOwn(connection.tools, tool.name),
    )
    await grade(
      connection.name,
      known.map((tool) => ({ tool: tool.name, hash: toolHash(tool), grade: "read" })),
    )
  }

  async function locked<T>(name: string, run: () => Promise<T>) {
    const TTL = 30_000
    for (let i = 0; i < 100; i++) {
      const held = await store.get<{ until: number }>("locks", name)
      const until = Date.now() + TTL
      const free = !held || held.data.until < Date.now()
      if (free && (await store.put("locks", name, { until }, { version: held?.version ?? null, expires: until }))) {
        try {
          return await run()
        } finally {
          await store.remove("locks", name).catch(() => {})
        }
      }
      await Bun.sleep(300)
    }
    throw new Error("the sign-in is being renewed elsewhere")
  }

  function credentials(connection: Connection) {
    if (connection.auth === "none") return undefined
    let used: string | undefined
    const read = async () => {
      const secret = (await store.get<Secret>("secrets", connection.name))?.data
      return secret?.token ?? secret?.tokens?.access_token
    }
    return {
      async token() {
        used = await read()
        if (!used) throw new NeedsLogin()
        return used
      },
      async onUnauthorized() {
        if (connection.auth === "token") throw new NeedsLogin()
        await locked(connection.name, async () => {
          // Another call may have renewed it meanwhile.
          if ((await read()) !== used) return
          const result = await auth(await provider(connection), {
            serverUrl: connection.url,
            scope: await scopeOf(connection),
            fetchFn: fetcher,
          })
          if (result !== "AUTHORIZED") throw new NeedsLogin()
        })
      },
    }
  }

  // ── the server itself ─────────────────────────────────────────────────────

  async function using<T>(connection: Connection, run: (client: Client) => Promise<T>) {
    const client = new Client({ name: "agent-connect", version: "0.1.0" }, { versionNegotiation: { mode: "auto" } })
    const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
      fetch: fetcher,
      authProvider: credentials(connection),
    })
    try {
      await client.connect(transport, { timeout: 30_000 })
      return await run(client)
    } finally {
      await client.close().catch(() => {})
    }
  }

  async function tools(connection: Connection): Promise<Tool[]> {
    const listed = await using(connection, async (client) => {
      const all: Tool[] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 })
        all.push(...(page.tools as Tool[]))
        cursor = page.nextCursor
      } while (cursor && all.length < 1000)
      return all
    })
    await store.put("catalogs", connection.name, { tools: listed, at: Date.now() })
    return listed
  }

  /** The tools as last seen, which may be a while ago. */
  const seen = async (name: string) => (await store.get<{ tools: Tool[]; at: number }>("catalogs", name))?.data

  /** Those that work, each with a revision that changes with its tools and their grades. */
  const offered = async () =>
    (
      await Promise.all(
        (await list())
          .filter((connection) => !connection.disabled)
          .map(async (connection) => {
            const catalog = await seen(connection.name)
            return catalog && { connection, revision: digest([connection, catalog.tools.map(toolHash)]).slice(0, 12) }
          }),
      )
    ).filter((item) => item !== undefined)

  const call = (connection: Connection, tool: Tool, args: Record<string, unknown>, signal?: AbortSignal) =>
    using(connection, (client) =>
      client.callTool(
        { name: tool.name, arguments: args },
        // The definition goes along so that the SDK neither lists the tools again nor checks the result against one.
        { timeout: CALL_TIMEOUT, signal, toolDefinition: { ...tool, outputSchema: undefined } as never },
      ),
    )

  /** Grades tools as the user saw them: one that changed since is refused, so nothing unseen is agreed to. */
  async function grade(name: string, grades: { tool: string; hash: string; grade: Grade }[]) {
    const known = new Map((await seen(name))?.tools.map((tool) => [tool.name, toolHash(tool)]))
    if (grades.some((item) => known.get(item.tool) !== item.hash))
      throw new Refused("그사이 도구가 바뀌었어요. 다시 확인해 주세요.")
    return update(name, (connection) => {
      if (connection.readOnly && grades.some((item) => item.grade === "write"))
        throw new Refused("읽기 전용 연결에는 쓰기를 허용할 수 없어요.")
      return {
        ...connection,
        tools: {
          ...connection.tools,
          ...Object.fromEntries(grades.map((item) => [item.tool, { grade: item.grade, hash: item.hash }])),
        },
      }
    })
  }

  return { services, get, list, add, addService, serviceOf, waits, remove, update, login, finish, tools, seen, offered, call, grade }
}
