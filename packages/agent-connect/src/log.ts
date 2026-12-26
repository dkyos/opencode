/** What was called, kept for 90 days. */
import { newestFirst, type Store } from "./store"

export type Entry = {
  at: number
  connection: string
  tool: string
  grade: "read" | "write" | "block"
  outcome: "ok" | "error" | "denied" | "expired" | "blocked" | "unknown"
  /** The beginning of the arguments. */
  input: string
  ms?: number
  by?: string
  session?: string
  note?: string
}

const KEEP = 90 * 24 * 60 * 60_000

export function createLog(store: Store) {
  return {
    /** A call goes on when its entry cannot be written, which is shown in the service's own log. */
    add: (entry: Omit<Entry, "at" | "input"> & { input: unknown }) => {
      const at = Date.now()
      const input = (JSON.stringify(entry.input) ?? "").slice(0, 300)
      const { note, session } = entry
      return store
        .put(
          "log",
          newestFirst(at),
          { ...entry, at, input, note: note?.slice(0, 300), session: session?.slice(0, 80) },
          { version: null, expires: at + KEEP },
        )
        .then(
          () => {},
          (err: Error) => console.error(`log: ${err.message}`),
        )
    },
    list: async (limit = 100) => (await store.list<Entry>("log", limit)).map((item) => item.data),
  }
}
export type Log = ReturnType<typeof createLog>
