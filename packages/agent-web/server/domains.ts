/**
 * Domain packs: each folder in domains/ holds what the agent needs to answer in one area.
 *
 *   domains/<id>/SKILL.md   when and how to use it
 *   domains/<id>/pack.json  title, sources and notes for the settings screen
 *   domains/<id>/mcp.ts     stdio MCP server over <DOMAIN_DATA_DIR>/<id>.sqlite, whose path it gets as <ID>_DB
 *
 * Every pack also gets HEALTH_DB, the user's own health records in opencode's data directory. It is a top-level *.db
 * there because that is what the gateway's backup copies safely (server/state.ts).
 *
 * A pack without its data file is left out, so missing data costs that area and not the chat.
 * `bun server/domains.ts` prints the resulting opencode config (run.sh server).
 */
import { existsSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { dataDir } from "./state"

/** The image holds each server bundled as mcp.js; the source tree has mcp.ts. */
const entry = (root: string, id: string) =>
  ["mcp.js", "mcp.ts"].map((file) => join(root, id, file)).find((path) => existsSync(path))

export const domainIds = (root: string) =>
  existsSync(root) ? readdirSync(root).filter((id) => entry(root, id) !== undefined) : []

export function domainConfig(root: string, data: string, state: string) {
  const ids = domainIds(root)
  const ready = ids.filter((id) => existsSync(join(data, `${id}.sqlite`)))
  for (const id of ids)
    if (!ready.includes(id)) console.error(`domain ${id}: no ${join(data, `${id}.sqlite`)}, left out`)
  return {
    skills: ready.map((id) => join(root, id)),
    mcp: {
      servers: Object.fromEntries(
        ready.map((id) => [
          id,
          {
            type: "local",
            command: [process.execPath, entry(root, id)],
            environment: {
              [`${id.toUpperCase()}_DB`]: join(data, `${id}.sqlite`),
              HEALTH_DB: join(state, "health.db"),
            },
            codemode: false,
          },
        ]),
      ),
    },
  }
}

if (import.meta.main) {
  const model = process.env.DEFAULT_MODEL
  const config = domainConfig(
    resolve(import.meta.dir, "../domains"),
    resolve(process.env.DOMAIN_DATA_DIR ?? "."),
    dataDir(),
  )
  console.log(JSON.stringify({ ...(model ? { model } : {}), ...config }))
}
