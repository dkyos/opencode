/**
 * The connection gateway (packages/agent-connect), when CONNECT_URL names it. It holds the tokens and asks the user
 * before a write; this app only learns which connections there are and calls them with its service account's ID token.
 * The connectors kept here from before are then no longer used, only listed until their tokens are deleted.
 *
 *   GET  /agent-api/connectors          the gateway's connections, its address, and what is left from before
 *   POST /agent-api/connectors/forget   deletes what is left, tokens included
 *
 * The connections are in a file next to the old connectors', from which plugin/connectors.ts gives them to opencode.
 */
import type { OpenCodeClient } from "@opencode/client"
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CONNECTORS_FILE, readConnectors, type Connector } from "./connectors"

export const CONNECTIONS_FILE = "agent-connections.json"
/** The entry in opencode's `identities` that signs the calls. */
export const IDENTITY = "connect"
const EVERY = 30_000

/** A new `revision` has opencode connect again, and so list the tools again. */
export type Connection = { name: string; title: string; revision: string }
export type Gateway = { connectors: Connector[]; gateway: { admin: string; error?: string; left: string[] } }

const localhost = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname)

/**
 * Prints the token. opencode runs it again when the token gets old. A cell of the hub asks the hub, which tells the gateway
 * whose agent calls.
 */
export const tokenCommand = (url: string) => {
  if (process.env.CELL_ID)
    return ["sh", "-c", 'curl -sf -X POST -H "authorization: Bearer $STATE_ACCESS_TOKEN" "$HUB_URL/token"']
  if (localhost(url)) return ["echo", "local"]
  return [
    "curl",
    "-sf",
    "-H",
    "Metadata-Flavor: Google",
    `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?format=full&audience=${encodeURIComponent(new URL(url).origin)}`,
  ]
}

async function token(url: string) {
  const proc = Bun.spawn(tokenCommand(url), { stdout: "pipe", stderr: "ignore" })
  const text = (await new Response(proc.stdout).text()).trim()
  if ((await proc.exited) !== 0 || !text) throw new Error("no ID token for the connection gateway")
  return text
}

export const readConnections = (file: string): Connection[] =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { connections: Connection[] }).connections : []

/** What opencode is to connect to. */
export const serversOf = (url: string, connections: Connection[]) =>
  Object.fromEntries(
    connections.map((item) => [
      item.name,
      {
        type: "remote" as const,
        url: `${new URL(url).origin}/mcp/${item.name}?revision=${item.revision}`,
        identity: IDENTITY,
      },
    ]),
  )

export function createConnect(options: { url: string; file: string; client: OpenCodeClient }) {
  const { url, file, client } = options
  const old = join(dirname(file), CONNECTORS_FILE)
  let admin = ""
  let error: string | undefined

  /** On an error the connections stay as they were. */
  async function refresh() {
    try {
      const res = await fetch(`${new URL(url).origin}/connections`, {
        headers: { authorization: `Bearer ${await token(url)}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(`the connection gateway answered ${res.status}`)
      const body = (await res.json()) as { admin: string; connections: Connection[] }
      admin = body.admin
      error = undefined
      const next = JSON.stringify({ connections: body.connections })
      if (existsSync(file) && readFileSync(file, "utf8") === next) return
      writeFileSync(`${file}.part`, next)
      renameSync(`${file}.part`, file)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      console.error(`connect: ${error}`)
    }
  }

  const credentials = async () =>
    (await client.credential.list()).filter((item) => item.integrationID.startsWith("mcp_"))

  async function list(): Promise<Gateway> {
    await refresh()
    const [servers, tokens] = await Promise.all([client.mcp.list(), credentials()])
    const live = new Map(servers.data.map((server) => [server.name, server]))
    const names = Object.keys(readConnectors(old))
    return {
      connectors: readConnections(file).map((item) => {
        const status = live.get(item.name)?.status ?? ({ status: "pending" } as const)
        return {
          name: item.name,
          title: item.title,
          status: status.status,
          error: "error" in status ? status.error : undefined,
          saved: false,
          oauth: false,
        }
      }),
      gateway: { admin, error, left: names.length || !tokens.length ? names : ["이전 로그인"] },
    }
  }

  async function forget() {
    // With a gateway nothing of opencode's signs in to an MCP server itself.
    await Promise.all((await credentials()).map((item) => client.credential.remove({ credentialID: item.id })))
    rmSync(old, { force: true })
    return Response.json({ ok: true })
  }

  void refresh()
  const timer = setInterval(() => void refresh(), EVERY)
  timer.unref()

  return {
    stop: () => clearInterval(timer),
    handle: async (req: Request, at: URL): Promise<Response> => {
      try {
        if (req.method === "GET") return Response.json(await list(), { headers: { "cache-control": "no-store" } })
        if (req.method === "POST" && at.pathname.endsWith("/forget")) return await forget()
        return Response.json({ error: "연결은 연결 게이트웨이에서 관리해요." }, { status: 403 })
      } catch (err) {
        console.error(`connect: ${err instanceof Error ? err.message : err}`)
        return Response.json({ error: "연결을 불러오지 못했어요." }, { status: 502 })
      }
    },
  }
}
