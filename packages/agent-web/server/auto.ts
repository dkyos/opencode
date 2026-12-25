/**
 * Which model Auto used for each step of a conversation, its subagents' included, and why.
 *
 *   GET /agent-api/auto?session=   { [messageID]: { tier, reason } }
 *
 * Reads the log plugin/auto/log.ts writes.
 */
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { join } from "node:path"

export const AUTO_STEPS = "/agent-api/auto"
export type AutoStep = { tier: "fast" | "balanced" | "strong"; reason: string }

export function createAutoSteps(state: string) {
  return function handle(req: Request, url: URL): Response {
    if (req.method !== "GET") return Response.json({ error: "method not allowed" }, { status: 405 })
    return Response.json(stepsOf(join(state, "agent-auto.db"), url.searchParams.get("session") ?? ""), {
      headers: { "cache-control": "no-store" },
    })
  }
}

export function stepsOf(path: string, sessionID: string): Record<string, AutoStep> {
  if (!existsSync(path)) return {}
  const db = new Database(path, { readonly: true })
  try {
    db.run("PRAGMA busy_timeout = 1000")
    const rows = db
      .query<
        AutoStep & { message: string },
        [string]
      >("SELECT message_id message, tier, reason FROM step WHERE root_id = ? AND message_id IS NOT NULL")
      .all(sessionID)
    return Object.fromEntries(rows.map((row) => [row.message, { tier: row.tier, reason: row.reason }]))
  } finally {
    db.close()
  }
}
