import { expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDuties, DUTIES, parseLessons, parsePlan, type Duties } from "../server/duties"
import { createFlows, FLOWS } from "../server/flows"
import { headline, plain } from "../src/plain"

type Rule = { action: string; effect: string }
type Session = { id: string; cost: number; permissions: Rule[]; messages: object[] }
/** opencode, as far as the agents use it. A prompt costs `price`. */
function setup(reply: (text: string) => string, price = 0.1) {
  const data = mkdtempSync(join(tmpdir(), "duties-"))
  const sessions = new Map<string, Session>()
  const prompts: { text: string; rules: Rule[] }[] = []
  const told: string[] = []
  const client = {
    session: {
      create: async (input: { id: string; permissions: Rule[] }) => void (sessions.has(input.id) || sessions.set(input.id, { ...input, cost: 0, messages: [] })),
      update: async (input: { sessionID: string; permissions?: Rule[] }) => void (input.permissions && (sessions.get(input.sessionID)!.permissions = input.permissions)),
      get: async (input: { sessionID: string }) => sessions.get(input.sessionID)!,
      interrupt: async () => {},
      wait: async () => {},
      prompt: async (input: { sessionID: string; id: string; text: string }) => {
        const session = sessions.get(input.sessionID)!
        prompts.push({ text: input.text, rules: session.permissions })
        session.cost += price
        session.messages.unshift({ type: "assistant", content: [{ type: "text", text: reply(input.text) }] }, { id: input.id, type: "user" })
      },
    },
    message: { list: async (input: { sessionID: string }) => ({ data: sessions.get(input.sessionID)!.messages }) },
  } as unknown as OpenCodeClient
  const notify = async (message: { body: string }) => void told.push(message.body)
  const flows = createFlows({ data, directory: "/w", client, notify })
  const duties = createDuties({ data, flows, notify })
  const send = async (handle: typeof duties.handle, path: string, method: string, body?: object) => {
    const url = new URL(`http://x${path}`)
    return (await handle(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url)).json()
  }
  const call = async (path = "", method = "GET", body?: object) => (await send(duties.handle, DUTIES + path, method, body)) as Duties & { error?: string }
  const decide = (id: string, body: object) => send(flows.handle, `${FLOWS}/runs/${id}`, "POST", body)
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const now = await call()
      if (now.duties.every((duty) => !duty.shift && !duty.tasks.some((task) => task.state === "working"))) return now
      await Bun.sleep(5)
    }
    throw new Error("still working")
  }
  return { prompts, told, flows, call, decide, settle }
}
const planning = (text: string) => text.includes("<open_tasks>")
const plan = (tasks: object[], rest: object = {}) => JSON.stringify({ report: "r", notes: "n1", tasks, ...rest })
const duty = { name: "위키 담당", goal: "위키를 정리한다", guide: "묻고 고친다", schedule: null, limit: 1 }

test("an agent plans, works without the user, and asks before it writes", async () => {
  let plans = 0
  const { prompts, told, call, decide, settle } = setup((text) => {
    if (text.startsWith("Judge")) return '{"pass": true}'
    if (!planning(text)) return "작업 결과"
    if (++plans > 1) return plan([])
    return plan([{ title: "조사", work: "읽기" }, { title: "고치기", work: "초안", check: "출처", write: "위키에 올리기" }], { questions: ["누가 봐요?"] })
  })
  const id = (await call("", "POST", duty)).duties[0]!.id
  await call(`/${id}/start`, "POST", {})
  const now = await settle()
  expect(now.duties[0]!.tasks.map((task) => [task.title, task.state])).toEqual([["조사", "done"], ["고치기", "review"], ["누가 봐요?", "question"]])
  expect(now.duties[0]!.notes).toBe("n1")
  expect(plans).toBe(2)
  expect(prompts.every((item) => item.rules[0]?.effect === "deny")).toBe(true)
  expect(told).toEqual(["업무 에이전트가 확인을 기다려요 (2개)"])

  const wait = now.waiting[0]!
  await decide(wait.id, { action: "revise", text: "더 짧게" })
  const again = await settle()
  expect(prompts.some((item) => item.text.startsWith("사용자가 고쳐 달라고 했어요.") && item.text.includes("더 짧게"))).toBe(true)
  expect(again.waiting[0]?.id).toBe(wait.id)
  await decide(wait.id, { action: "approve" })
  expect((await settle()).duties[0]!.tasks[1]!.state).toBe("done")
  expect(prompts.at(-1)!.rules).toEqual([])
})

test("answers and refusals reach the next plan", async () => {
  let plans = 0
  const { prompts, call, decide, settle } = setup((text) =>
    planning(text) ? (++plans === 1 ? plan([{ title: "올리기", work: "초안", write: "올리기" }], { questions: ["언제요?"] }) : plan([])) : "x",
  )
  const id = (await call("", "POST", duty)).duties[0]!.id
  await call(`/${id}/start`, "POST", {})
  const now = await settle()
  await decide(now.waiting[0]!.id, { action: "stop", text: "아직 일러요" })
  await call(`/${id}/tell`, "POST", { text: "금요일", task: now.duties[0]!.tasks[1]!.id })
  const after = await settle()
  const last = prompts.at(-1)!.text
  expect(last).toContain("아직 일러요")
  expect(last).toContain('질문 "언제요?"에 대한 답: 금요일')
  expect(after.duties[0]!.inbox).toEqual([])
  expect(after.duties[0]!.tasks[0]!.state).toBe("dropped")
})

test("the agent learns from corrections before its next work, and the user can take it back", async () => {
  const learning = (text: string) => text.includes("<feedback>")
  let lessons: object[] = []
  const { prompts, call, decide, settle } = setup((text) => {
    if (learning(text)) return JSON.stringify({ lessons })
    return planning(text) ? plan(prompts.length === 1 ? [{ title: "올리기", work: "초안", write: "올리기" }] : []) : "x"
  }, 0.01)
  const id = (await call("", "POST", duty)).duties[0]!.id
  await call(`/${id}/start`, "POST", {})
  const now = await settle()
  expect(prompts.some((item) => learning(item.text))).toBe(false)
  await decide(now.waiting[0]!.id, { action: "revise", text: "표로 써 주세요" })
  await settle()
  lessons = [{ text: "결과는 표로 정리한다", from: 1 }, { text: "근거 없음", from: 9 }]
  const before = prompts.length
  await call(`/${id}/start`, "POST", {})
  const learned = (await settle()).duties[0]!
  expect(learned.lessons!.map(({ text, said }) => ({ text, said }))).toEqual([{ text: "결과는 표로 정리한다", said: "표로 써 주세요" }])
  expect(learned.feedback).toEqual([])
  const [thought, planned] = prompts.slice(before)
  expect(learning(thought!.text)).toBe(true)
  expect(thought!.rules).toEqual([{ action: "*", resource: "*", effect: "deny" }] as never)
  expect(planned!.text).toContain("- 결과는 표로 정리한다")

  lessons = [{ text: "결과는 세 줄로 쓴다", from: 1, replaces: learned.lessons![0]!.id }]
  await call(`/${id}/tell`, "POST", { text: "표 말고 세 줄로요" })
  const changed = (await settle()).duties[0]!.lessons!
  expect(changed.map((item) => item.text)).toEqual(["결과는 세 줄로 쓴다"])
  expect((await call(`/${id}/lesson`, "POST", { id: changed[0]!.id, text: "" })).duties[0]!.lessons).toEqual([])
})

test("work goes on when nothing can be learned", async () => {
  const { prompts, call, settle } = setup((text) => (planning(text) ? plan([]) : "no json"))
  const id = (await call("", "POST", duty)).duties[0]!.id
  await call(`/${id}/tell`, "POST", { text: "안녕" })
  await settle()
  expect(prompts.map((item) => planning(item.text))).toEqual([false, true])
  expect(parseLessons('{"lessons": [{"text": "a", "from": 0}, {"text": "", "from": 1}]}', [{ said: "x", about: "" }])).toEqual([])
})

test("work ends at the daily limit, and rounds have an end", async () => {
  const endless = (text: string) => (planning(text) ? plan([{ title: "일", work: "일" }]) : "x")
  const costly = setup(endless, 0.6)
  const id = (await costly.call("", "POST", duty)).duties[0]!.id
  await costly.call(`/${id}/start`, "POST", {})
  const now = await costly.settle()
  expect(costly.prompts).toHaveLength(2)
  expect(now.duties[0]!.last?.note).toContain("비용")

  const cheap = setup(endless, 0.01)
  const other = (await cheap.call("", "POST", duty)).duties[0]!.id
  await cheap.call(`/${other}/start`, "POST", {})
  await cheap.settle()
  expect(cheap.prompts.filter((item) => planning(item.text))).toHaveLength(3)
})

test("a draft that reached the limit still waits for the user, and is written once approved", async () => {
  const { call, decide, settle } = setup(
    (text) => (planning(text) ? plan([{ title: "올리기", work: "초안", check: "c", write: "올리기" }]) : text.startsWith("Judge") ? '{"pass": true}' : "초안"),
    1,
  )
  const id = (await call("", "POST", { ...duty, limit: 2 })).duties[0]!.id
  await call(`/${id}/start`, "POST", {})
  const now = await settle()
  expect(now.spent).toBe(3)
  await decide(now.waiting[0]!.id, { action: "approve" })
  expect((await settle()).duties[0]!.tasks[0]!.state).toBe("done")
})

test("a schedule starts a shift, and a wake waits for all of it", async () => {
  let plans = 0
  const { flows, call } = setup((text) => (planning(text) ? plan(++plans > 1 ? [] : [{ title: "일", work: "일" }]) : "x"))
  await call("", "POST", { ...duty, schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" } })
  await flows.work(3000)
  expect(plans).toBe(0)
  flows.tick(Date.now() + 24 * 60 * 60_000)
  await flows.work(5000)
  const now = (await call()).duties[0]!
  expect([now.shift, now.tasks[0]?.state, plans]).toEqual([undefined, "done", 2])
})

test("stopping, deleting, and a plan that cannot be read", async () => {
  const { call, settle } = setup(() => "no plan")
  const id = (await call("", "POST", duty)).duties[0]!.id
  await call(`/${id}/start`, "POST", {})
  expect((await settle()).duties[0]!.last?.note).toContain("계획을 읽지")
  await call(`/${id}/start`, "POST", {})
  const stopped = await call(`/${id}/stop`, "POST", {})
  expect(stopped.duties[0]!.shift).toBeUndefined()
  expect((await call(`/${id}/nothing`, "POST", {})).error).toBeDefined()
  expect((await call("", "POST", { ...duty, limit: 50 })).error).toContain("비용")
  expect((await call(`/${id}`, "DELETE")).duties).toEqual([])
})

test("a question brings what is needed to answer it", () => {
  const { questions } = parsePlan(plan([], { questions: [{ title: "범위는요?", detail: "두 곳이에요.", options: ["A", 3, "B"] }] }))
  expect(questions).toEqual([{ title: "범위는요?", detail: "두 곳이에요.", options: ["A", "B"] }])
})

test("cards leave out what only tools need", () => {
  expect(plain("조직개편(`8QWgPXaSFF2T`) 이후 `2_henergy` 문서(출처: `vusGRDTyvKOL`, `CEG1aXpWJqql`)가 달라요.")).toBe("조직개편 이후 2_henergy 문서가 달라요.")
  expect(plain("루트인 `2_henergy`(`9FpLqWZMDXid`, 275건)")).toBe("루트인 2_henergy(275건)")
  expect(headline("짧은 질문이에요?")).toEqual({ title: "짧은 질문이에요?", rest: "" })
  const long = headline(`범위를 어떻게 잡을까요? ${"설명이 길어요. ".repeat(10)}`)
  expect(long.title).toBe("범위를 어떻게 잡을까요?")
  expect(long.rest).toStartWith("설명이")
})

test("a plan is read with limits", () => {
  const many = parsePlan(`\`\`\`json\n${plan(Array.from({ length: 9 }, () => ({ title: "t", work: "w", rights: "all" })), { questions: [1, "a", "b", "c"] })}\n\`\`\``)
  expect(many.tasks).toHaveLength(3)
  expect(many.tasks[0]).toEqual({ title: "t", work: "w", why: "", check: "", write: "" })
  expect(many.questions).toEqual([{ title: "a", detail: "", options: [] }])
  expect(() => parsePlan("{}")).toThrow()
})
