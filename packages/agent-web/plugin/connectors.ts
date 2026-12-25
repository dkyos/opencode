/** Gives opencode the connectors the user added in the app (server/connectors.ts), in every project, as they change. */
import type { Plugin } from "@opencode/plugin"
import { unwatchFile, watchFile } from "node:fs"
import { join } from "node:path"
import { CONNECTORS_FILE, readConnectors } from "../server/connectors"
import { dataDir } from "../server/state"

export async function setupConnectors(ctx: Parameters<Plugin.Plugin["setup"]>[0]) {
  const file = join(dataDir(), CONNECTORS_FILE)
  const warn = (err: unknown) => console.error(`agent-web.connectors: ${err instanceof Error ? err.message : err}`)
  let servers: ReturnType<typeof readConnectors> = {}
  const read = () => {
    try {
      servers = readConnectors(file)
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
