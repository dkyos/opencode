/**
 * Gives opencode the connectors the user added in the app (server/connectors.ts), or with a connection gateway that one's
 * connections and no others (server/connect.ts), in every project, as they change.
 */
import type { Plugin } from "@opencode/plugin"
import { unwatchFile, watchFile } from "node:fs"
import { join } from "node:path"
import { CONNECTIONS_FILE, readConnections, serversOf } from "../server/connect"
import { CONNECTORS_FILE, readConnectors } from "../server/connectors"
import { dataDir } from "../server/state"

export async function setupConnectors(ctx: Parameters<Plugin.Plugin["setup"]>[0]) {
  const gateway = typeof ctx.options.connect === "string" ? ctx.options.connect : undefined
  const file = join(dataDir(), gateway ? CONNECTIONS_FILE : CONNECTORS_FILE)
  const load = () => (gateway ? serversOf(gateway, readConnections(file)) : readConnectors(file))
  const warn = (err: unknown) => console.error(`agent-web.connectors: ${err instanceof Error ? err.message : err}`)
  let servers: ReturnType<typeof load> = {}
  const read = () => {
    try {
      servers = load()
    } catch (err) {
      warn(err)
    }
  }
  read()
  await ctx.mcp.transform((editor) => {
    for (const [name, config] of Object.entries(servers)) editor.set(name, config)
  })
  const changed = () => {
    read()
    void ctx.mcp.reload().catch(warn)
  }
  // Polling, because the file is replaced as a whole and may not exist yet.
  watchFile(file, { interval: 500 }, changed)
  return () => unwatchFile(file, changed)
}
