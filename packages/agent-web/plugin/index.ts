/**
 * What agent-web adds to the agent loop, loaded into opencode by server/loop.ts: Auto, which picks the model (auto/), the
 * user's connectors (connectors.ts), and two limits.
 *
 * - Repeats: a call that keeps giving the same result while nothing new is tried is refused, so the model changes course.
 * - Budget: one request, subagents and goal rounds included, may spend `budget` dollars. The model is told to wrap up at
 *   80%; past the limit its tools are refused, which leaves it to answer with what it has. Messages the user adds while
 *   it works count as the same request.
 *
 * The state is in memory: a turn resumed after a restart starts with a fresh allowance.
 */
import type { Plugin } from "@opencode/plugin"
import { setupAuto } from "./auto"
import { setupConnectors } from "./connectors"

type Context = Parameters<Plugin.Plugin["setup"]>[0]

/** The same call may give the same result this many times. */
const REPEATS = 3
const WRAP_UP = 0.8
/** Model steps after the limit before the turn is stopped, for a model that keeps calling tools. */
const GRACE = 3

/** Notices repeated calls of one session. */
export function createRepeats(limit = REPEATS) {
  const seen = new Map<string, { result: string; count: number }>()
  return {
    blocked: (call: string) => (seen.get(call)?.count ?? 0) >= limit,
    record(call: string, result: string) {
      const known = seen.get(call)
      if (known?.result === result) return void known.count++
      // A new call or a new result is progress: running the same tests again after an edit is no loop.
      for (const entry of seen.values()) entry.count = 0
      seen.set(call, { result, count: 1 })
    },
  }
}

/** What one request has spent. `limit` 0 never runs out. */
export function createBudget(limit: number) {
  let spent = 0
  let told = false
  let over = 0
  return {
    add: (cost: number) => void (spent += cost),
    exceeded: () => limit > 0 && spent >= limit,
    /** Called before each model step. */
    step(): "wrap-up" | "stop" | undefined {
      if (limit <= 0) return
      if (spent >= limit && ++over > GRACE) return "stop"
      if (told || spent < limit * WRAP_UP) return
      told = true
      return "wrap-up"
    },
  }
}

/** Key order is up to the model and must not make two calls different. */
export const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  ) ?? ""

const plugin: Plugin.Plugin = {
  id: "agent-web.loop",
  async setup(ctx: Context) {
    await setupAuto(ctx)
    const release = await setupConnectors(ctx)
    const limit = Number(ctx.options.budget ?? 0)
    const repeats = new Map<string, ReturnType<typeof createRepeats>>()
    const budgets = new Map<string, ReturnType<typeof createBudget>>()
    /** Requests whose subagents still work: they wake the session again, and what follows belongs to the same request. */
    const waiting = new Set<string>()
    const refused = new Set<string>()
    /** Sessions with a message from the user that no new turn has started on yet. */
    const asked = new Set<string>()
    const roots = new Map<string, string>()

    const rootOf = async (sessionID: string): Promise<string> => {
      const known = roots.get(sessionID)
      if (known) return known
      const { parentID } = await ctx.session.get({ sessionID })
      const root = parentID ? await rootOf(parentID) : sessionID
      roots.set(sessionID, root)
      return root
    }
    const of = <T>(map: Map<string, T>, key: string, make: () => T) => {
      const value = map.get(key) ?? make()
      map.set(key, value)
      return value
    }
    const budgetOf = async (sessionID: string) => of(budgets, await rootOf(sessionID), () => createBudget(limit))
    const forget = (sessionID: string) => {
      repeats.delete(sessionID)
      budgets.delete(sessionID)
      waiting.delete(sessionID)
      asked.delete(sessionID)
    }

    // A subagent's prompt comes from its parent and spends the same budget.
    await ctx.session.hook("prompt", async (event) => {
      repeats.delete(event.sessionID)
      if ((await rootOf(event.sessionID)) === event.sessionID) asked.add(event.sessionID)
    })

    await ctx.tool.hook("execute.before", async (event) => {
      const refuse = (message: string) => {
        refused.add(event.id)
        throw new Error(message)
      }
      if ((await budgetOf(event.sessionID)).exceeded())
        refuse("The budget for this request is used up, so no more tools run. Answer now: what you found, what is left.")
      // A program may poll on purpose; it is one call to the model.
      if (event.codemode) return
      if (of(repeats, event.sessionID, createRepeats).blocked(`${event.tool} ${stable(event.input)}`))
        refuse(
          `This exact ${event.tool} call already gave the same result ${REPEATS} times. Do not repeat it: try another approach, or tell the user what blocks you.`,
        )
    })

    await ctx.tool.hook("execute.after", (event) => {
      if (refused.delete(event.id) || event.codemode) return
      const result = event.status === "completed" ? stable(event.result.content ?? event.result.output) : event.error.message
      of(repeats, event.sessionID, createRepeats).record(`${event.tool} ${stable(event.input)}`, result)
    })

    await ctx.session.hook("experimental.step", async (event) => {
      // A new request begins when the agent turns to it, not when it is sent: until then the running one goes on
      // spending its own budget. A turn nobody asked for, after a subagent, belongs to the request before it.
      if (event.first && asked.has(event.sessionID)) forget(event.sessionID)
      const next = (await budgetOf(event.sessionID)).step()
      if (next === "stop") void ctx.session.interrupt({ sessionID: event.sessionID }).catch(() => {})
      if (next === "wrap-up")
        event.messages.push({
          text: "<system-update>\nMost of the budget for this request is spent. Finish the most important part, then answer.\n</system-update>",
        })
    })

    await ctx.session.hook("experimental.idle", (event) => {
      if (event.background.some((work) => work.kind === "subagent")) waiting.add(event.sessionID)
      else waiting.delete(event.sessionID)
    })

    const watch = async () => {
      for await (const event of ctx.event.subscribe({
        types: [
          "session.step.ended",
          "session.step.failed",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
          "session.deleted",
        ],
      })) {
        const { sessionID } = event.data
        if (event.type === "session.deleted") {
          forget(sessionID)
          roots.delete(sessionID)
          continue
        }
        if (event.type === "session.step.ended" || event.type === "session.step.failed") {
          const { cost } = event.data
          if (cost) await budgetOf(sessionID).then((budget) => budget.add(cost), () => {})
          continue
        }
        repeats.delete(sessionID)
        if (event.type !== "session.execution.succeeded" || !waiting.has(sessionID)) forget(sessionID)
      }
    }
    void watch().catch((err) => console.error(`agent-web.loop: ${err instanceof Error ? err.message : err}`))
    return release
  },
}

export default plugin
