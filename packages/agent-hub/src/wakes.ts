/**
 * Wakes the cells for what they are to do by themselves. A cell is off while nobody uses it, so it tells the hub when it
 * wants to be up next: one record per cell in the collection `wakes`.
 *
 * `tick` runs every few minutes. A cell it wakes answers when its work is done, or after 25 minutes, and has then named
 * its next time. Until that the record holds a time after which it is tried again, so that two ticks do not wake it twice.
 */
import type { Store } from "@opencode/agent-connect/store"
import type { Keys } from "./keys"
import type { Members } from "./members"

const MINUTE = 60_000
/** A cell works for 25 minutes at most before it answers (agent-web's gateway.ts). */
const LEASE = 35 * MINUTE
const LONGEST = 6 * 60 * MINUTE

type Wake = { at: number; tries: number }

export type Wakes = ReturnType<typeof createWakes>

export function createWakes(options: {
  store: Store
  members: Members
  keys: Keys
  /** Where the cell answers, started if need be, and what a request to it needs besides. */
  reach: (id: string) => Promise<{ url: URL; headers?: Record<string, string> }>
}) {
  const { store, members } = options

  async function wake(id: string, version: string, tries: number, now: number) {
    const member = await members.byCell(id)
    if (!member?.active) return store.remove("wakes", id)
    if (!(await store.put("wakes", id, { at: now + LEASE, tries } satisfies Wake, { version }))) return
    const held = (await store.get<Wake>("wakes", id))?.version
    const failed = await (async () => {
      const { url, headers } = await options.reach(id)
      const res = await fetch(new URL("/agent-api/wake", url), {
        method: "POST",
        headers: {
          ...headers,
          "x-agent-user": await options.keys.sign(`cell:${id}`, { email: member.email, role: "hub" }, 300),
        },
        signal: AbortSignal.timeout(27 * MINUTE),
      })
      if (!res.ok) throw new Error(`the cell answered ${res.status}`)
    })().then(
      () => false,
      (err: Error) => {
        console.error(`wake ${id}: ${err.message}`)
        return true
      },
    )
    // Unless the cell named a time meanwhile.
    if (failed && held)
      await store.put(
        "wakes",
        id,
        { at: Date.now() + Math.min(LONGEST, 5 * MINUTE * 2 ** tries), tries: tries + 1 } satisfies Wake,
        { version: held },
      )
  }

  return {
    async set(id: string, at: number | null) {
      if (at === null) return store.remove("wakes", id)
      await store.put("wakes", id, { at, tries: 0 } satisfies Wake)
    },
    /** Wakes who is due and waits for them, or until `most` milliseconds are over: the rest goes on by itself. */
    async tick(most: number, now = Date.now()) {
      const due = (await store.list<Wake>("wakes", 2000)).filter((item) => item.data.at <= now)
      const all = Promise.all(
        due.map((item) =>
          wake(item.id, item.version, item.data.tries, now).catch((err: Error) =>
            console.error(`wake ${item.id}: ${err.message}`),
          ),
        ),
      )
      await Promise.race([all, Bun.sleep(most)])
      return due.length
    },
  }
}
