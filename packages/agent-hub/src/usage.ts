/**
 * What each person's agent spent on models, and what it may. One record per person and month, in a collection per month:
 * a call reads one, the admin's pages all of a month.
 *
 * What running calls may cost is held until they are done, so that many at once cannot pass a limit together. Holds are
 * kept in this process.
 */
import type { Store } from "@opencode/agent-connect/store"
import type { Member } from "./members"

export type Count = { cost: number; calls: number; input: number; output: number; failed: number; refused: number }
export type Month = {
  email: string
  days: Record<string, Count>
  models: Record<string, { cost: number; calls: number }>
}
export type Limits = { day: number; month: number }
/** `company` is for all together in a month, `keep` the days after which the data of who left is deleted, 0 for never. */
export type Settings = Limits & { company: number; keep: number }
export const DEFAULTS: Settings = { day: 5, month: 50, company: 500, keep: 0 }

const ZONE = "Asia/Seoul"
export const today = (at = Date.now()) => new Date(at).toLocaleDateString("sv-SE", { timeZone: ZONE })
export const monthOf = (day = today()) => day.slice(0, 7)
export const none = (): Count => ({ cost: 0, calls: 0, input: 0, output: 0, failed: 0, refused: 0 })
export const sum = (counts: Count[]) =>
  counts.reduce(
    (all, item) => ({
      cost: all.cost + item.cost,
      calls: all.calls + item.calls,
      input: all.input + item.input,
      output: all.output + item.output,
      failed: all.failed + item.failed,
      refused: all.refused + item.refused,
    }),
    none(),
  )
export const total = (month?: Month) => sum(Object.values(month?.days ?? {}))
export const limitsOf = (member: Member, settings: Settings): Limits => ({
  day: settings.day,
  month: settings.month,
  ...member.limits,
})

export type Usage = ReturnType<typeof createUsage>
export type Hold = { usd: number; done(count: Partial<Count>, model: string): Promise<void> }

export function createUsage(store: Store) {
  const held = new Map<string, number>()
  const heldBy = (cell?: string) =>
    cell === undefined ? [...held.values()].reduce((a, b) => a + b, 0) : (held.get(cell) ?? 0)
  let everyone: { at: number; month: string; cost: number } | undefined
  let settled: { at: number; value: Settings } | undefined

  const list = async (month = monthOf()) =>
    new Map((await store.list<Month>(`usage-${month}`, 2000)).map((item) => [item.id, item.data]))
  const read = async (cell: string, month = monthOf()) => (await store.get<Month>(`usage-${month}`, cell))?.data

  async function settings() {
    if (settled && Date.now() - settled.at < 10_000) return settled.value
    const value = { ...DEFAULTS, ...(await store.get<Settings>("settings", "limits"))?.data }
    settled = { at: Date.now(), value }
    return value
  }
  async function spentByAll() {
    const month = monthOf()
    if (!everyone || everyone.month !== month || Date.now() - everyone.at > 10_000)
      everyone = { at: Date.now(), month, cost: sum([...(await list(month)).values()].map(total)).cost }
    return everyone.cost
  }

  async function add(member: Member, count: Partial<Count>, model?: string) {
    const day = today()
    for (let i = 0; i < 50; i++) {
      const found = await store.get<Month>(`usage-${monthOf(day)}`, member.cell)
      const data = found?.data ?? { email: member.email, days: {}, models: {} }
      data.days[day] = sum([data.days[day] ?? none(), { ...none(), ...count }])
      if (model) {
        const was = data.models[model] ?? { cost: 0, calls: 0 }
        data.models[model] = { cost: was.cost + (count.cost ?? 0), calls: was.calls + (count.calls ?? 0) }
      }
      if (await store.put(`usage-${monthOf(day)}`, member.cell, data, { version: found?.version ?? null })) {
        if (everyone) everyone.cost += count.cost ?? 0
        return data
      }
      await Bun.sleep(Math.random() * 20)
    }
    throw new Error("the usage record was busy")
  }

  return {
    list,
    read,
    settings,
    add,
    async change(value: Settings) {
      await store.put("settings", "limits", value)
      settled = undefined
    },
    /**
     * Sets aside what a call may cost: `most`, or less when little is left, but never less than `least`. Answers with the
     * limit that is in the way, if there is one.
     */
    async hold(member: Member, least: number, most = least): Promise<Hold | keyof Limits | "company"> {
      const [month, all, set] = [await read(member.cell), await spentByAll(), await settings()]
      const limits = limitsOf(member, set)
      // From here to the hold nothing is awaited: calls that come together see each other's.
      const mine = heldBy(member.cell)
      const room = {
        day: limits.day - (month?.days[today()]?.cost ?? 0) - mine,
        month: limits.month - total(month).cost - mine,
        company: set.company - all - heldBy(),
      }
      const full = (["day", "month", "company"] as const).find((key) => least > room[key])
      if (full) return full
      // A quarter of what is left at most, so that one long answer does not keep out the calls beside it.
      const usd = Math.max(least, Math.min(most, Math.min(...Object.values(room)) / 4))
      held.set(member.cell, mine + usd)
      return {
        usd,
        async done(count, model) {
          // Written first, so that no call slips in between the two.
          await add(member, count, model).finally(() => held.set(member.cell, Math.max(0, heldBy(member.cell) - usd)))
        },
      }
    },
  }
}
