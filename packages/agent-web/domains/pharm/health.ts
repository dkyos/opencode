/**
 * What the user told the agent about their own health: medicines, allergies, conditions, reviews and notes.
 *
 * It is the user's data, not the domain's, so it lives apart from pharm.sqlite in opencode's data directory, where the
 * gateway's backup copies databases. Several MCP processes may open it at once.
 */
import { Database } from "bun:sqlite"
import { chmodSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

export const KINDS = ["medicine", "allergy", "condition", "review", "note"] as const
export const PREGNANCY = ["pregnant", "not_pregnant", "not_applicable"] as const
type Kind = (typeof KINDS)[number]
type Pregnancy = (typeof PREGNANCY)[number]

export type HealthRecord = {
  id: number
  kind: Kind
  name: string
  seq: string | null
  detail: string | null
  started: string | null
  ended: string | null
  updated: string
}
export type SaveInput = {
  id?: number
  kind?: Kind
  name?: string
  seq?: string
  detail?: string
  started?: string
  ended?: string
}
export type PersonInput = { birth?: string; pregnancy?: Pregnancy | "" }
export type Health = ReturnType<typeof openHealth>

/** A pregnancy answer goes stale; after this many days it counts as unknown and is asked again. */
const PREGNANCY_DAYS = { pregnant: 300, not_pregnant: 30, not_applicable: Infinity }
const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/

const seoulToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })

export function openHealth(path: string, today = seoulToday) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  chmodSync(path, 0o600)
  db.run("PRAGMA busy_timeout = 5000")
  // Deleted health data must not linger in free pages.
  db.run("PRAGMA secure_delete = ON")
  db.run(`CREATE TABLE IF NOT EXISTS record (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, name TEXT NOT NULL, seq TEXT, detail TEXT,
    started TEXT, ended TEXT, updated TEXT NOT NULL)`)
  db.run("CREATE TABLE IF NOT EXISTS person (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL)")

  const records = () => db.query<HealthRecord, []>("SELECT * FROM record ORDER BY id").all()
  // A partial date ("2026-12") counts as still current until that period is over.
  const current = (record: HealthRecord) => !record.ended || record.ended >= today().slice(0, record.ended.length)

  function save(input: SaveInput) {
    for (const date of [input.started, input.ended])
      if (date && !DATE.test(date)) throw new Error(`Invalid date ${date}: use YYYY, YYYY-MM or YYYY-MM-DD`)
    const known = records()
    const old = input.id === undefined ? known.find((record) => same(record, input)) : byId(known, input.id)
    const kind = input.kind ?? old?.kind
    const name = input.name?.trim() || old?.name
    if (!kind || !name) throw new Error("kind and name are required for a new record")
    // Omitted fields keep their value; an empty string clears one. The product belongs to the name: a renamed record
    // must not go on being checked as the medicine it was before.
    const field = (key: "detail" | "started" | "ended") => (input[key] ?? old?.[key]) || null
    const seq = (input.seq ?? (name === old?.name ? old.seq : null)) || null
    return db
      .query<HealthRecord, (string | number | null)[]>(
        `INSERT INTO record (id, kind, name, seq, detail, started, ended, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, name = excluded.name, seq = excluded.seq,
           detail = excluded.detail, started = excluded.started, ended = excluded.ended, updated = excluded.updated
         RETURNING *`,
      )
      .get(old?.id ?? null, kind, name, seq, field("detail"), field("started"), field("ended"), today())!
  }

  /** Telling the agent twice about a medicine still being taken is one record, not two doses of it. */
  function same(record: HealthRecord, input: SaveInput) {
    if (record.kind !== input.kind || record.kind === "review" || record.kind === "note" || !current(record))
      return false
    if (record.seq && input.seq) return record.seq === input.seq
    return record.name === input.name?.trim()
  }

  function remove(id: number) {
    const record = byId(records(), id)
    db.run("DELETE FROM record WHERE id = ?", [id])
    return record
  }

  function setPerson(input: PersonInput) {
    if (input.birth && !DATE.test(input.birth))
      throw new Error(`Invalid birth date ${input.birth}: use YYYY, YYYY-MM or YYYY-MM-DD`)
    for (const [key, value] of Object.entries(input)) {
      if (value) db.run("INSERT OR REPLACE INTO person VALUES (?, ?, ?)", [key, value, today()])
      if (value === "") db.run("DELETE FROM person WHERE key = ?", [key])
    }
    return person()
  }

  function person() {
    const rows = new Map(
      db
        .query<{ key: string; value: string; updated: string }, []>("SELECT * FROM person")
        .all()
        .map((row) => [row.key, row]),
    )
    const birth = rows.get("birth")?.value
    const pregnancy = rows.get("pregnancy")
    const answer = pregnancy?.value as Pregnancy | undefined
    const days = pregnancy ? (Date.parse(today()) - Date.parse(pregnancy.updated)) / 86_400_000 : 0
    return {
      birth,
      ages: birth ? agesOn(birth, today()) : undefined,
      pregnancy: answer && days <= PREGNANCY_DAYS[answer] ? answer : undefined,
    }
  }

  function profile() {
    const all = records()
    const medicines = all.filter((record) => record.kind === "medicine")
    const of = (kind: Kind) => all.filter((record) => record.kind === kind)
    return {
      person: person(),
      medicines: medicines.filter(current),
      past_medicines: medicines.filter((record) => !current(record)),
      allergies: of("allergy").filter(current),
      conditions: of("condition").filter(current),
      past_conditions: of("condition").filter((record) => !current(record)),
      reviews: of("review"),
      notes: of("note"),
    }
  }

  return { save, remove, setPerson, person, profile, close: () => db.close() }
}

function byId(records: HealthRecord[], id: number) {
  const record = records.find((item) => item.id === id)
  if (!record) throw new Error(`No health record with id ${id}`)
  return record
}

/** Every age the birth date allows: without month and day the birthday may or may not have passed. */
export function agesOn(birth: string, today: string) {
  const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4))
  const now = today.slice(5)
  const day = birth.slice(5)
  const ages = !day || (day.length === 2 && now.startsWith(day)) ? [years - 1, years] : [day <= now ? years : years - 1]
  return ages.filter((age) => age >= 0)
}
