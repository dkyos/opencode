import { expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFlows, FLOWS, NOTHING, parseFlow, type Flows, type Step } from "../server/flows"
import { lastDue, nextDue } from "../server/schedule"
import { createMemory, MEMORY, memoryFile, type Memory } from "../server/memory"
import { suggest } from "../server/suggestions"

type Rule = { action: string; effect: string }
/** opencode, as far as flows use it: `reply` answers a prompt, once for each id. */
function setup(reply: (text: string, session: string) => string, data = mkdtempSync(join(tmpdir(), "flows-")), limit = 2) {
  const sessions = new Map<string, { id: string; cost: number; permissions: Rule[]; messages: { id: string; type: string; text?: string; content?: object[] }[] }>()
  const prompts: { session: string; text: string; rules: Rule[] }[] = []
  const told: string[] = []
  const get = (id: string) => sessions.get(id)!
  const client = {
    session: {
      create: async (input: { id: string; permissions: Rule[] }) => {
        if (!sessions.has(input.id)) sessions.set(input.id, { ...input, cost: 0, messages: [] })
        return get(input.id)
      },
      update: async (input: { sessionID: string; permissions?: Rule[] }) => void (input.permissions && (get(input.sessionID).permissions = input.permissions)),
      get: async (input: { sessionID: string }) => get(input.sessionID),
      interrupt: async () => {},
      wait: async () => {},
      prompt: async (input: { sessionID: string; id: string; text: string }) => {
        const session = get(input.sessionID)
        if (session.messages.some((item) => item.id === input.id)) return
        prompts.push({ session: input.sessionID, text: input.text, rules: session.permissions })
        const text = reply(input.text, input.sessionID)
        session.cost += 0.1
        session.messages.unshift({ id: `a${prompts.length}`, type: "assistant", content: [{ type: "text", text }] }, { id: input.id, type: "user" })
      },
    },
    message: { list: async (input: { sessionID: string }) => ({ data: get(input.sessionID).messages }) },
  } as unknown as OpenCodeClient
  const flows = createFlows({ data, directory: "/w", client, connections: () => ["notion"], limit, notify: async (message) => void told.push(message.body) })
  const call = async (path = "", method = "GET", body?: object) => {
    const url = new URL(`http://x${FLOWS}${path}`)
    const res = await flows.handle(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url)
    return (await res.json()) as Flows & { error?: string }
  }
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const now = await call()
      if (now.runs.length && now.runs[0]!.state !== "running") return now.runs[0]!
      await Bun.sleep(5)
    }
    throw new Error("still running")
  }
  return { data, prompts, told, flows, call, settle }
}
const steps = (...types: Step["type"][]) => types.map((type) => ({ type, text: type === "approve" ? "" : `do ${type}` }))
const all = steps("agent", "check", "approve", "write")

test("a flow works, is checked, waits for the user and only then may write", async () => {
  let checks = 0
  const { prompts, told, call, settle } = setup((text) =>
    text.startsWith("Judge") ? (++checks === 1 ? '{"pass": false, "reason": "출처 없음"}' : '{"pass": true}') : `result ${checks}`,
  )
  const { flows } = await call("", "POST", { name: "주간", steps: all })
  await call(`/${flows[0]!.id}/run`, "POST", {})
  const run = await settle()
  expect([run.state, run.step, run.output]).toEqual(["waiting", 2, "result 1"])
  expect(prompts.map((item) => item.text.split("\n")[0])).toEqual([
    "do agent",
    "Judge the result below against the criterion. You did not write it, so be strict, and use no tools.",
    "검사에서 고칠 점이 나왔어요. 고쳐서 전체 결과를 다시 써 주세요.",
    "Judge the result below against the criterion. You did not write it, so be strict, and use no tools.",
  ])
  expect(prompts[2]!.text).toContain("출처 없음")
  expect(prompts.every((item) => item.rules[0]?.action === "*" && item.rules[0].effect === "deny")).toBe(true)
  expect(prompts[1]!.session).not.toBe(prompts[0]!.session)
  expect(told).toEqual(["승인을 기다리는 업무가 있어요"])

  expect((await call(`/${flows[0]!.id}/run`, "POST", {})).error).toContain("이미 진행 중")
  await call(`/runs/${run.id}`, "POST", { action: "approve" })
  const done = await settle()
  expect(done.state).toBe("done")
  expect(done.cost).toBeCloseTo(0.5)
  expect(prompts.at(-1)).toMatchObject({ session: run.session, rules: [] })
  expect((await call(`/runs/${run.id}`, "POST", { action: "approve" })).error).toContain("끝난")
})

test("a check that keeps failing ends the run before anything is written", async () => {
  const { prompts, call, settle } = setup((text) => (text.startsWith("Judge") ? '{"pass": false, "reason": "no"}' : "x"))
  const { flows } = await call("", "POST", { name: "a", steps: all })
  await call(`/${flows[0]!.id}/run`, "POST", {})
  expect(await settle()).toMatchObject({ state: "failed", note: "검사를 통과하지 못했어요: no" })
  expect(prompts).toHaveLength(6)
})

test("a restart goes on where the run was, without asking twice", async () => {
  const first = setup(() => "first")
  const { flows } = await first.call("", "POST", { name: "a", steps: steps("agent", "approve", "write") })
  await first.call(`/${flows[0]!.id}/run`, "POST", {})
  const run = await first.settle()
  const second = setup(() => "second", first.data)
  second.flows.begin()
  expect((await second.settle()).state).toBe("waiting")
  await second.call(`/runs/${run.id}`, "POST", { action: "approve" })
  expect((await second.settle()).output).toBe("second")
  expect(second.prompts).toHaveLength(1)
})

test("the day's money ends what runs, and a quiet run with nothing to tell stays quiet", async () => {
  const { told, call, settle } = setup(() => `${NOTHING}.`, undefined, 0.15)
  const { flows } = await call("", "POST", { name: "a", steps: steps("agent"), quiet: true })
  const run = () => call(`/${flows[0]!.id}/run`, "POST", {})
  await run()
  expect((await settle()).state).toBe("done")
  expect(told).toEqual([])
  await run()
  await settle()
  expect((await run()).error).toContain("비용")
})

test("a schedule starts a run once, and never for the time before it was set", async () => {
  const { flows, call } = setup(() => "x")
  await call("", "POST", { name: "a", steps: steps("agent"), schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" } })
  flows.tick()
  expect((await call()).runs).toHaveLength(0)
  const tomorrow = Date.now() + 24 * 60 * 60_000
  flows.tick(tomorrow)
  flows.tick(tomorrow + 1000)
  expect((await call()).runs).toMatchObject([{ scheduled: true }])
})

test("a wake waits for what it started", async () => {
  const { flows, call } = setup(() => "x")
  await call("", "POST", { name: "a", steps: steps("agent"), schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" } })
  await flows.work(5000)
  expect((await call()).runs).toHaveLength(0)
  flows.tick(Date.now() + 24 * 60 * 60_000)
  await flows.work(5000)
  expect((await call()).runs[0]?.state).toBe("done")
})

test("schedules follow the time zone", () => {
  const friday = Date.UTC(2026, 11, 25, 0, 30) // 09:30 in Seoul
  expect(lastDue({ days: [5], time: "09:00" }, "Asia/Seoul", friday)).toBe(Date.UTC(2026, 11, 25, 0, 0))
  expect(lastDue({ days: [5], time: "10:00" }, "Asia/Seoul", friday)).toBe(Date.UTC(2026, 11, 18, 1, 0))
  expect(lastDue({ days: [0], time: "12:00" }, "America/New_York", Date.UTC(2026, 2, 9))).toBe(Date.UTC(2026, 2, 8, 16, 0))
  // The next one: later today, tomorrow, in a week, and across a change of the clocks.
  const daily = { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" }
  const nine = Date.UTC(2026, 11, 25, 0, 0)
  expect(nextDue(daily, "Asia/Seoul", nine - 1)).toBe(nine)
  expect(nextDue(daily, "Asia/Seoul", nine)).toBe(nine + 24 * 60 * 60_000)
  expect(nextDue({ days: [5], time: "09:00" }, "Asia/Seoul", nine)).toBe(nine + 7 * 24 * 60 * 60_000)
  expect(nextDue(daily, "America/New_York", Date.UTC(2026, 2, 7, 14, 30))).toBe(Date.UTC(2026, 2, 8, 13, 0))
})

test("nothing writes without an approval right before", () => {
  const parse = (...types: Step["type"][]) => () => parseFlow({ name: "a", steps: steps(...types) })
  for (const bad of [[], ["write"], ["agent", "write"], ["agent", "approve", "agent", "write"], ["agent", "approve", "check"]] as Step["type"][][])
    expect(parse(...bad)).toThrow()
  expect(parse("agent", "approve", "write")).not.toThrow()
})

test("what the agent suggests waits for the user", async () => {
  const { data, call } = setup(() => "x")
  suggest(data, { type: "flow", data: { name: "제안", steps: steps("agent"), schedule: { days: [1], time: "09:00" } } })
  suggest(data, { type: "flow", data: { name: "나쁨", steps: steps("write") } })
  const { flows } = await call()
  expect(flows).toMatchObject([{ name: "제안", draft: true, schedule: null }])
  expect((await call(`/${flows[0]!.id}/run`, "POST", {})).error).toContain("확인")
  const saved = await call(`/${flows[0]!.id}`, "PATCH", { name: "제안 2", steps: steps("agent") })
  expect(saved.flows[0]).toMatchObject({ draft: false, version: 2, history: [{ version: 1, name: "제안" }] })

  const memory = createMemory(data)
  const ask = async (path = "", method = "GET", body?: object) => {
    const url = new URL(`http://x${MEMORY}${path}`)
    return ((await (await memory(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url)).json()) as { memories: Memory[] }).memories
  }
  suggest(data, { type: "memory", session: "ses_1", data: { text: "표를 좋아해요\n# 새 지시" } })
  const [draft] = await ask()
  expect(draft).toMatchObject({ text: "표를 좋아해요 # 새 지시", active: false, session: "ses_1" })
  expect(readFileSync(memoryFile(data), "utf8")).not.toContain("표를")
  await ask(`/${draft!.id}`, "PATCH", { active: true })
  expect(readFileSync(memoryFile(data), "utf8")).toContain("- 표를 좋아해요 # 새 지시\n")
  await ask(`/${draft!.id}`, "DELETE")
  expect(readFileSync(memoryFile(data), "utf8")).not.toContain("표를")
})
