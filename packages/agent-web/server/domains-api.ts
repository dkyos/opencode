/**
 * What the settings screen shows and edits: the domain packs with their data, and the user's own health records.
 *
 *   GET    /agent-api/domains                   packs and the state of their data
 *   GET    /agent-api/domains/pharm/search?q=   products, through the same search the agent uses
 *   GET    /agent-api/health                    all records, and what each one is checked as
 *   POST   /agent-api/health                    add a record, or change one by id
 *   PATCH  /agent-api/health                    birth date and pregnancy
 *   DELETE /agent-api/health/<id>
 */
import { Database } from "bun:sqlite"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { KINDS, openHealth, type PersonInput, PREGNANCY, type SaveInput } from "../domains/pharm/health"
import { openPharm } from "../domains/pharm/pharm"
import { domainIds } from "./domains"

export const DOMAINS = "/agent-api/domains"
export const HEALTH = "/agent-api/health"

type Pack = {
  title: string
  icon: string
  description: string
  sources: string[]
  notes: string[]
  /** Table in the pack's data -> what its rows are called. */
  counts: Record<string, string>
}

// Health data must not stay in a browser or proxy cache.
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } })
const fail = (status: number, message: string) => json({ error: message }, status)

export function createDomains(paths: { root: string; data: string; state: string }) {
  const file = (id: string) => join(paths.data, `${id}.sqlite`)
  // Opened on first use: the saved state is restored after this module loads.
  const opened: { health?: ReturnType<typeof openHealth>; pharm?: ReturnType<typeof openPharm> } = {}
  const health = () => (opened.health ??= openHealth(join(paths.state, "health.db")))
  const pharm = () => (existsSync(file("pharm")) ? (opened.pharm ??= openPharm(file("pharm"))) : undefined)

  function describe(id: string) {
    const pack = JSON.parse(readFileSync(join(paths.root, id, "pack.json"), "utf8")) as Pack
    const about = { id, ...pack, counts: [] as { label: string; value: number }[] }
    if (!existsSync(file(id))) return { ...about, ready: false }
    const db = new Database(file(id), { readonly: true })
    try {
      return {
        ...about,
        ready: true,
        size: statSync(file(id)).size,
        date: db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'data_date'").get()?.value,
        counts: Object.entries(pack.counts).map(([table, label]) => ({
          label,
          value: db.query<{ n: number }, []>(`SELECT count(*) n FROM "${table}"`).get()?.n ?? 0,
        })),
      }
    } finally {
      db.close()
    }
  }

  function records() {
    const { person, ...lists } = health().profile()
    const data = pharm()
    return {
      person,
      ...Object.fromEntries(
        Object.entries(lists).map(([key, list]) => [
          key,
          // null: a medicine or allergy no check can use, because its ingredients are unknown.
          list.map((record) => ({ ...record, checked_as: data?.checkedAs(record) ?? null })),
        ]),
      ),
    }
  }

  return async function handle(req: Request, url: URL): Promise<Response> {
    try {
      if (url.pathname === DOMAINS && req.method === "GET") return json(domainIds(paths.root).map(describe))
      if (url.pathname === `${DOMAINS}/pharm/search` && req.method === "GET") {
        const data = pharm()
        return data
          ? json(data.search({ name: url.searchParams.get("q") ?? "", limit: 6 }))
          : fail(503, "약 데이터가 없습니다")
      }
      if (url.pathname === HEALTH) {
        if (req.method === "GET") return json(records())
        if (req.method === "POST") {
          const input = saveInput(await req.json().catch(() => undefined))
          if (input.seq && !pharm()?.hasProduct(input.seq)) return fail(400, "약 데이터에 없는 제품입니다")
          health().save(input)
          return json(records())
        }
        if (req.method === "PATCH") {
          health().setPerson(personInput(await req.json().catch(() => undefined)))
          return json(records())
        }
        return fail(405, "method not allowed")
      }
      const id = url.pathname.match(/^\/agent-api\/health\/(\d+)$/)?.[1]
      if (id && req.method === "DELETE") {
        health().remove(Number(id))
        return json(records())
      }
      return fail(404, "not found")
    } catch (err) {
      return fail(400, err instanceof Error ? err.message : String(err))
    }
  }
}

const strings = <K extends string>(body: Record<string, unknown>, keys: readonly K[]) =>
  Object.fromEntries(
    keys.flatMap((key) => (typeof body[key] === "string" ? [[key, body[key].trim().slice(0, 1000)]] : [])),
  ) as Partial<Record<K, string>>

function saveInput(value: unknown): SaveInput {
  const body = Object(value) as Record<string, unknown>
  const kind = KINDS.find((item) => item === body.kind)
  return {
    ...strings(body, ["name", "seq", "detail", "started", "ended"]),
    ...(kind ? { kind } : {}),
    ...(typeof body.id === "number" ? { id: body.id } : {}),
  }
}

function personInput(value: unknown): PersonInput {
  const body = Object(value) as Record<string, unknown>
  const pregnancy = [...PREGNANCY, "" as const].find((item) => item === body.pregnancy)
  return { ...strings(body, ["birth"]), ...(pregnancy === undefined ? {} : { pregnancy }) }
}
