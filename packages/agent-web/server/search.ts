/**
 * Finds conversations by what was said in them, for the sidebar.
 *
 *   GET /agent-api/search?q=   newest first, each with its latest matching message
 *
 * Reads opencode's own database. Its full-text index matches whole words, while Korean joins particles to them
 * ("타이레놀을"), so this looks for the terms anywhere in the text instead.
 */
import { Database } from "bun:sqlite"
import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

export const SEARCH = "/agent-api/search"

export type Found = { sessionID: string; title: string; messageID?: string; before: string; match: string; after: string }

const LIMIT = 30
const AROUND = 40

export function createSearch(state: string) {
  return function handle(req: Request, url: URL): Response {
    if (req.method !== "GET") return Response.json({ error: "method not allowed" }, { status: 405 })
    return Response.json(find(state, url.searchParams.get("q") ?? ""), { headers: { "cache-control": "no-store" } })
  }
}

/** Conversations whose title or one message holds every word of the query. */
export function find(state: string, query: string): Found[] {
  const terms = [...new Set(fold(query).split(/\s+/).filter(Boolean))].slice(0, 8)
  const path = database(state)
  if (!path || terms.join("").length < 2) return []
  const db = new Database(path, { readonly: true })
  try {
    const found = new Map<string, Found>()
    const visible = "s.parent_id IS NULL AND s.time_archived IS NULL"
    const messages = db.query<{ id: string; session: string; title: string | null; data: string }, string[]>(
      `SELECT m.id, m.session_id session, s.title, m.data FROM session_message m JOIN session_v2 s ON s.id = m.session_id
       WHERE m.type IN ('user', 'assistant') AND ${visible} ${terms.map(() => "AND m.data LIKE ? ESCAPE '!'").join(" ")}
       ORDER BY m.time_created DESC, m.seq DESC`,
    )
    // The row is JSON that also holds reasoning, tool calls and files: narrow down there, decide on the text itself.
    for (const row of messages.iterate(...terms.map(inJson))) {
      if (found.has(row.session)) continue
      const text = said(row.data)
      const folded = fold(text)
      if (!terms.every((term) => folded.includes(term))) continue
      found.set(row.session, { sessionID: row.session, title: row.title ?? "", messageID: row.id, ...snippet(text, terms[0]!) })
      if (found.size >= LIMIT) break
    }
    const titles = db.query<{ id: string; title: string }, []>(
      `SELECT s.id, s.title FROM session_v2 s WHERE ${visible} AND s.title IS NOT NULL ORDER BY s.time_updated DESC`,
    )
    const named = titles
      .all()
      .filter((row) => !found.has(row.id) && terms.every((term) => fold(row.title).includes(term)))
      .map((row) => ({ sessionID: row.id, title: row.title, before: "", match: "", after: "" }))
    return [...named, ...found.values()].slice(0, LIMIT)
  } finally {
    db.close()
  }
}

/** What the user said in chats after `since`, the latest first. Flows and agents write their own prompts and are left out. */
export function sayings(state: string, since: number, limit: number) {
  const path = database(state)
  if (!path) return []
  const db = new Database(path, { readonly: true })
  try {
    return db
      .query<{ session: string; at: number; data: string }, [number, number]>(
        `SELECT m.session_id session, m.time_created at, m.data FROM session_message m JOIN session_v2 s ON s.id = m.session_id
         WHERE m.type = 'user' AND m.time_created > ? AND s.parent_id IS NULL AND s.time_archived IS NULL AND s.id NOT GLOB 'ses_flow_*'
         ORDER BY m.time_created DESC, m.seq DESC LIMIT ?`,
      )
      .all(since, limit)
      .flatMap(({ session, at, data }) => {
        const text = said(data).trim()
        return text ? [{ session, at, text }] : []
      })
  } finally {
    db.close()
  }
}

/** The channel is part of the file name (opencode.db, opencode-<channel>.db): the one in use was written last. */
function database(state: string) {
  if (!existsSync(state)) return
  return readdirSync(state)
    .filter((name) => /^opencode.*\.db$/.test(name))
    .map((name) => join(state, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}

const fold = (text: string) => text.normalize("NFC").toLowerCase()
const inJson = (term: string) => `%${JSON.stringify(term).slice(1, -1).replace(/[%_!]/g, "!$&")}%`

function said(data: string) {
  const message = JSON.parse(data) as { text?: string; content?: { type: string; text?: string }[] }
  return (
    message.text ?? (message.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n")
  )
}

function snippet(source: string, term: string) {
  const text = source.normalize("NFC").replace(/[#*`>|]+/g, "").replace(/\s+/g, " ").trim()
  const at = text.toLowerCase().indexOf(term)
  if (at < 0) return { before: text.slice(0, AROUND * 2), match: "", after: "" }
  const from = Math.max(0, at - AROUND / 2)
  return {
    before: (from ? "…" : "") + text.slice(from, at),
    match: text.slice(at, at + term.length),
    after: text.slice(at + term.length, at + term.length + AROUND),
  }
}
