/** A server to connect to, and the gateway in front of it, both real and on this machine. */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { createMcpHandler, Server } from "@modelcontextprotocol/server"
import { randomBytes } from "node:crypto"
import { createAdminSide } from "../src/admin"
import { createApprovals } from "../src/approvals"
import type { Check } from "../src/auth"
import { createConnections } from "../src/connections"
import { createLog } from "../src/log"
import { createAgentSide } from "../src/mcp"
import { toolHash, type Grade, type Tool } from "../src/policy"
import type { Service } from "../src/services"
import { firestore, sealed, sqlite } from "../src/store"

const tool = (name: string, annotations?: Tool["annotations"]): Tool => ({
  name,
  description: `${name} it`,
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
  ...(annotations ? { annotations } : {}),
})

/**
 * Records the calls it gets. With `oauth` it wants an access token, each good until `expire()`. With `app` it is as
 * Google: it registers nobody, names more scopes than one wants, and gives a refresh token at the sign-in only.
 */
export function upstream(options: { oauth?: boolean; token?: string; app?: { id: string; secret: string } } = {}) {
  const state = {
    tools: [tool("search", { readOnlyHint: true }), tool("save"), tool("trash_page")],
    calls: [] as { name: string; args: unknown }[],
    access: "",
    refresh: "",
    refreshes: 0,
    challenge: "",
    forms: [] as Record<string, string>[],
    broken: false,
  }
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "upstream", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler("tools/list", async () => ({ tools: state.tools as never }))
    server.setRequestHandler("tools/call", async (call) => {
      state.calls.push({ name: call.params.name, args: call.params.arguments })
      if (state.broken) throw new Error("cut off")
      return { content: [{ type: "text" as const, text: `did ${call.params.name}` }] }
    })
    return server
  })
  const issue = (renewed = false) => {
    state.access = randomBytes(8).toString("hex")
    if (options.app && renewed)
      return Response.json({ access_token: state.access, token_type: "Bearer", expires_in: 3600 })
    state.refresh = randomBytes(8).toString("hex")
    return Response.json({
      access_token: state.access,
      refresh_token: state.refresh,
      token_type: "Bearer",
      expires_in: 3600,
    })
  }
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/mcp") {
        const token = options.oauth ? state.access || "none" : options.token
        if (token && req.headers.get("authorization") !== `Bearer ${token}`)
          return new Response("", {
            status: 401,
            headers: {
              "www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`,
            },
          })
        return handler.fetch(req)
      }
      if (!options.oauth) return new Response("", { status: 404 })
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({
          resource: `${url.origin}/mcp`,
          authorization_servers: [url.origin],
          ...(options.app ? { scopes_supported: ["all", "read"] } : {}),
        })
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: url.origin,
          authorization_endpoint: `${url.origin}/authorize`,
          token_endpoint: `${url.origin}/token`,
          ...(options.app ? {} : { registration_endpoint: `${url.origin}/register` }),
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: [options.app ? "client_secret_post" : "none"],
        })
      if (url.pathname === "/register")
        return Response.json({ ...((await req.json()) as object), client_id: "me" }, { status: 201 })
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await req.text())
        state.forms.push(Object.fromEntries(form))
        if (options.app && (form.get("client_id") !== options.app.id || form.get("client_secret") !== options.app.secret))
          return Response.json({ error: "invalid_client" }, { status: 401 })
        if (form.get("grant_type") === "authorization_code") {
          const hash = new Bun.CryptoHasher("sha256").update(form.get("code_verifier") ?? "").digest("base64url")
          return hash === state.challenge ? issue() : Response.json({ error: "invalid_grant" }, { status: 400 })
        }
        // A refresh token works once, as with many servers.
        await Bun.sleep(50)
        if (form.get("refresh_token") !== state.refresh)
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        state.refreshes++
        return issue(true)
      }
      return new Response("", { status: 404 })
    },
  })
  return Object.assign(state, { url: `http://127.0.0.1:${http.port}/mcp`, stop: () => http.stop(true) })
}

export function gateway(checks: { user?: Check; agent?: Check; services?: Service[] } = {}) {
  const emulator = process.env.FIRESTORE_EMULATOR_HOST
  const backend = emulator
    ? firestore({
        project: `t${randomBytes(6).toString("hex")}`,
        database: "(default)",
        host: `http://${emulator}`,
        token: async () => "owner",
      })
    : sqlite(":memory:")
  const store = sealed(backend, randomBytes(32))
  const connections = createConnections({ store, local: true, services: checks.services })
  const approvals = createApprovals(store, 10)
  const log = createLog(store)
  const parts = { connections, approvals, log }
  const admin = createAdminSide({
    ...parts,
    origin: "http://admin.test",
    check: checks.user ?? (async () => "me@example.com"),
  })
  const agent = createAgentSide({ ...parts, admin: "http://admin.test", check: checks.agent ?? (async () => "agent") })
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: agent })
  const origin = `http://127.0.0.1:${http.port}`

  /** The client opencode uses. `visit` stands for what happens once the approval's address is shown. */
  async function client(name: string, visit: (id: string) => Promise<"accept" | "cancel"> = async () => "accept") {
    const client = new Client(
      { name: "test", version: "1" },
      { capabilities: { elicitation: { url: {} } }, versionNegotiation: { mode: "auto" } },
    )
    client.setRequestHandler("elicitation/create", async (request) => ({
      action: await visit((request.params as { url: string }).url.split("/").at(-1)!),
    }))
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${name}`)))
    return client
  }
  /** Presses a button of the admin pages. */
  const press = (
    path: string,
    form: Record<string, string>,
    headers: Record<string, string> = { "sec-fetch-site": "same-origin" },
  ) => admin(new Request(`http://admin.test${path}`, { method: "POST", body: new URLSearchParams(form), headers }))
  const show = async (path: string) => (await admin(new Request(`http://admin.test${path}`))).text()
  async function answer(id: string, yes: boolean) {
    const item = await approvals.read(id)
    return press(`/approvals/${id}`, { args: item!.argsHash, answer: yes ? "yes" : "no" })
  }
  async function grade(name: string, grades: Record<string, Grade>) {
    const connection = (await connections.get(name))!
    const tools = await connections.tools(connection)
    await connections.grade(
      name,
      tools.flatMap((tool) =>
        grades[tool.name] ? [{ tool: tool.name, hash: toolHash(tool), grade: grades[tool.name]! }] : [],
      ),
    )
  }
  return {
    ...parts,
    backend,
    store,
    admin,
    agent,
    origin,
    client,
    press,
    show,
    answer,
    grade,
    stop: () => http.stop(true),
  }
}

export const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text
