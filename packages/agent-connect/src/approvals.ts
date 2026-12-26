/**
 * Writes that wait for the user. An approval holds the very arguments that will be sent: the user sees them, and the call
 * is made with them, not with what the agent sends later. It works once.
 *
 *   waiting ──▶ approved ──▶ running ──▶ done | failed | unknown
 *      └──────▶ denied, or it runs out
 *
 * `unknown`: the call was cut off, so nobody knows whether it was carried out. It is never repeated.
 */
import { digest, toolHash, type Tool } from "./policy"
import type { Connection } from "./connections"
import { newestFirst, type Store } from "./store"

export type State = "waiting" | "approved" | "denied" | "running" | "done" | "failed" | "unknown"
export type Approval = {
  id: string
  connection: string
  title: string
  /** Where it goes. */
  url: string
  tool: Pick<Tool, "name" | "title" | "description">
  toolHash: string
  /** Emptied once it is settled. */
  args: Record<string, unknown>
  argsHash: string
  /** What the caller says it is, which nothing depends on. */
  session?: string
  state: State
  created: number
  expires: number
  by?: string
  note?: string
}

export const WAIT = 10 * 60_000
const KEEP = 24 * 60 * 60_000
/** More than the user could look through means that something runs wild. */
const MOST = 20
const MAX_ARGS = 600_000

export type Approvals = ReturnType<typeof createApprovals>

export function createApprovals(store: Store, every = 1_000) {
  const read = async (id: string) =>
    /^\d{15}-[a-f0-9]{32}$/.test(id) ? (await store.get<Approval>("approvals", id))?.data : undefined
  const list = async () => (await store.list<Approval>("approvals")).map((item) => item.data)
  const open = (item: Approval) => item.state === "waiting" && item.expires > Date.now()

  async function ask(connection: Connection, tool: Tool, args: Record<string, unknown>, session?: string) {
    if (JSON.stringify(args).length > MAX_ARGS) throw new Error("The arguments are too large to be approved (600 KB).")
    if ((await list()).filter(open).length >= MOST)
      throw new Error("Too many calls already wait for the user's approval. Wait until they are answered.")
    const created = Date.now()
    const item: Approval = {
      id: newestFirst(created),
      connection: connection.name,
      title: connection.title,
      url: connection.url,
      tool: { name: tool.name, title: tool.title, description: tool.description },
      toolHash: toolHash(tool),
      args,
      argsHash: digest(args),
      session: session?.slice(0, 80),
      state: "waiting",
      created,
      expires: created + WAIT,
    }
    await store.put("approvals", item.id, item, { version: null, expires: created + KEEP })
    return item
  }

  /** Moves on only from `from`, and only once however many try. */
  async function move(id: string, from: State, change: Partial<Approval> & { state: State }) {
    const found = await store.get<Approval>("approvals", id)
    if (!found || found.data.state !== from) return undefined
    // An approval nobody came back for must not be used later on. The minute is for an answer at the last moment.
    if (change.state === "running" && found.data.expires + 60_000 < Date.now()) return undefined
    const next = { ...found.data, ...change }
    const moved = await store.put("approvals", id, next, { version: found.version, expires: next.created + KEEP })
    return moved ? next : undefined
  }

  /** The user's answer to the arguments with this hash. */
  async function answer(id: string, argsHash: string, yes: boolean, by: string) {
    const item = await read(id)
    if (!item || !open(item) || item.argsHash !== argsHash) return undefined
    return move(id, "waiting", yes ? { state: "approved", by } : { state: "denied", by, args: {} })
  }

  /** Waits for the answer, or for the time to run out. */
  async function settled(id: string, signal: AbortSignal) {
    for (;;) {
      const item = await read(id)
      if (!item || item.state !== "waiting" || item.expires <= Date.now() || signal.aborted) return item
      await Bun.sleep(every)
    }
  }

  return { read, list, open, ask, move, answer, settled }
}
