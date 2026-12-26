/**
 * What the agent suggests the app to keep: a memory or a flow. The plugin's tools (plugin/suggest.ts) run in opencode's
 * process and leave a file each; memory.ts and flows.ts take them in as drafts, which count only once the user agrees.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type Suggestion = { type: "memory" | "flow"; session?: string; data: unknown }

const folder = (data: string) => join(data, "agent-suggestions")

export function suggest(data: string, suggestion: Suggestion) {
  const dir = folder(data)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${suggestion.type}-${Date.now()}-${randomBytes(3).toString("hex")}`)
  writeFileSync(`${file}.part`, JSON.stringify(suggestion))
  renameSync(`${file}.part`, `${file}.json`)
}

/** Hands over each waiting suggestion once. One that cannot be read is dropped. */
export function take(data: string, type: Suggestion["type"], accept: (suggestion: Suggestion) => void) {
  const dir = folder(data)
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir).toSorted()) {
    if (!name.startsWith(`${type}-`) || !name.endsWith(".json")) continue
    try {
      accept(JSON.parse(readFileSync(join(dir, name), "utf8")) as Suggestion)
    } catch (err) {
      console.error(`suggestion ${name}: ${err instanceof Error ? err.message : err}`)
    }
    rmSync(join(dir, name), { force: true })
  }
}

/** Replaces a file in one go, so that nobody reads half of it. */
export function replace(file: string, text: string) {
  writeFileSync(`${file}.new`, text)
  renameSync(`${file}.new`, file)
}

export const fail = (status: number, error: string) => Response.json({ error }, { status })
/** For the user to read as it is. */
export class Refused extends Error {}
