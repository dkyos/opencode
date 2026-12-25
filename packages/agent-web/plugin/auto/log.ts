/**
 * What Auto decided and how it turned out, in agent-auto.db next to opencode's database, where the gateway's backup
 * copies it (server/state.ts).
 *
 * `turn` holds one request: what was known, the choice with its propensity, the outcome, and what the user did next.
 * `step` holds one model call. Neither holds any conversation text; session_id and message_id lead to it for as long as
 * the conversation exists. Times are in milliseconds.
 */
import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import type { Tier } from "./policy"

const TURN = {
  session_id: "TEXT NOT NULL",
  /** The conversation the user sees; differs from session_id for a subagent. */
  root_id: "TEXT NOT NULL",
  agent: "TEXT NOT NULL",
  policy: "INTEGER NOT NULL",
  started: "INTEGER NOT NULL",
  ended: "INTEGER",
  /** JSON: the policy's features, the conversation's size, the tier before, and the models on offer. */
  features: "TEXT NOT NULL",
  rules: "REAL",
  /** The fast model's reading, how long it took, and why there is none. */
  reading: "REAL",
  reading_ms: "INTEGER",
  reading_error: "TEXT",
  score: "REAL",
  tier: "TEXT NOT NULL",
  propensity: "REAL NOT NULL",
  explored: "INTEGER NOT NULL",
  reason: "TEXT NOT NULL",
  outcome: "TEXT",
  steps: "INTEGER NOT NULL DEFAULT 0",
  tool_calls: "INTEGER NOT NULL DEFAULT 0",
  tool_errors: "INTEGER NOT NULL DEFAULT 0",
  cost: "REAL NOT NULL DEFAULT 0",
  /** A hash of the request, to tell asking again from asking something else. */
  request: "TEXT",
  /** What the user did about the reply: regenerated, edited, switched:<model>, or continued. */
  feedback: "TEXT",
  feedback_at: "INTEGER",
} as const
const STEP = {
  turn_id: "INTEGER NOT NULL",
  session_id: "TEXT NOT NULL",
  root_id: "TEXT NOT NULL",
  number: "INTEGER NOT NULL",
  message_id: "TEXT",
  model: "TEXT NOT NULL",
  tier: "TEXT NOT NULL",
  reason: "TEXT NOT NULL",
  /** The tokens the conversation had before this step. */
  context: "INTEGER NOT NULL",
  started: "INTEGER NOT NULL",
  first_token: "INTEGER",
  ended: "INTEGER",
  finish: "TEXT",
  error: "TEXT",
  cost: "REAL",
  tokens: "TEXT",
  tool_calls: "INTEGER NOT NULL DEFAULT 0",
  tool_errors: "INTEGER NOT NULL DEFAULT 0",
} as const

type Previous = {
  id: number
  tier: Tier
  started: number
  ended: number | null
  steps: number
  toolCalls: number
  toolErrors: number
  cost: number
  hash: string
  feedback: string | null
  message: string | null
}
type Value = string | number | null
type Row<Table> = { [Key in keyof Table]?: Value }
export type TurnRow = Row<typeof TURN>
export type StepRow = Row<typeof STEP>

export function openLog(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  db.run("PRAGMA busy_timeout = 3000")
  for (const [table, columns] of Object.entries({ turn: TURN, step: STEP })) {
    const fields = Object.entries(columns)
    db.run(
      `CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, ${fields.map((field) => field.join(" ")).join(", ")})`,
    )
    const known = new Set(
      db
        .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name),
    )
    for (const [name, type] of fields)
      if (!known.has(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type.replace(/ NOT NULL$/, "")}`)
  }
  db.run("CREATE INDEX IF NOT EXISTS step_root ON step (root_id)")
  db.run("CREATE INDEX IF NOT EXISTS turn_session ON turn (session_id)")

  const insert = (table: "turn" | "step", row: object) => {
    const keys = Object.keys(row)
    const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`
    return Number(db.query(sql).run(...(Object.values(row) as Value[])).lastInsertRowid)
  }
  const update = (table: "turn" | "step", id: number, row: object) => {
    const sql = `UPDATE ${table} SET ${Object.keys(row)
      .map((key) => `${key} = ?`)
      .join(", ")} WHERE id = ?`
    db.query(sql).run(...(Object.values(row) as Value[]), id)
  }
  return {
    addTurn: (row: TurnRow) => insert("turn", row),
    addStep: (row: StepRow) => insert("step", row),
    setTurn: (id: number, row: TurnRow) => update("turn", id, row),
    setStep: (id: number, row: StepRow) => update("step", id, row),
    /** Where a session was before this process started. */
    last: (sessionID: string) => {
      const turn = db
        .query<Previous, [string]>(
          `SELECT id, tier, started, ended, steps, tool_calls toolCalls, tool_errors toolErrors, cost, request hash, feedback,
             (SELECT message_id FROM step WHERE turn_id = turn.id AND message_id IS NOT NULL ORDER BY number LIMIT 1) message
           FROM turn WHERE session_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(sessionID)
      const steps = turn
        ? db
            .query<
              { model: string; tokens: string | null },
              [number]
            >("SELECT model, tokens FROM step WHERE turn_id = ? ORDER BY id")
            .all(turn.id)
        : []
      return turn ? { turn, steps } : undefined
    },
    close: () => db.close(),
  }
}
