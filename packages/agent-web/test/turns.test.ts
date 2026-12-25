import { expect, test } from "bun:test"
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client"
import { blocksOf, duration, groupTurns, warningsOf, withSending, type Sending } from "../src/turns"

const user = (id: string) => ({ id, type: "user", text: "질문", time: { created: 0 } }) as SessionMessageInfo
const reply = (id: string, created: number, content: object[], time = {}) =>
  ({ id, type: "assistant", content, time: { created, ...time } }) as unknown as SessionMessageAssistant
const tool = (id: string, completed: number) => ({
  type: "tool",
  id,
  name: "pharm_search",
  state: { status: "completed", input: {}, content: [] },
  time: { created: 0, completed },
})

test("groups the model calls between two user messages into one reply", () => {
  const entries = groupTurns([user("u1"), reply("a1", 0, []), reply("a2", 0, []), user("u2"), reply("a3", 0, [])])
  expect(entries.map((entry) => (entry.kind === "turn" ? entry.messages.map((m) => m.id) : entry.key))).toEqual([
    "u1",
    ["a1", "a2"],
    "u2",
    ["a3"],
  ])
})

test("joins work across calls, keeps texts in place and counts the wait for the first word", () => {
  const blocks = blocksOf([
    reply("a1", 1000, [{ type: "reasoning", text: " " }, tool("t1", 3000)]),
    reply("a2", 3000, [{ type: "reasoning", text: "비교" }, tool("t2", 5000)], { completed: 5000 }),
    reply("a3", 5000, [{ type: "text", text: "답" }], { firstToken: 7000, completed: 9000 }),
    reply("a4", 9000, [tool("t3", 9500)]),
  ])
  expect(blocks.map((block) => block.kind)).toEqual(["work", "text", "work"])
  expect(blocks[0]).toMatchObject({ started: 1000, ended: 7000, parts: [{ id: "t1" }, { text: "비교" }, { id: "t2" }] })
})

test.each([
  [200, "1초"],
  [12_400, "12초"],
  [60_000, "1분"],
  [95_000, "1분 35초"],
])("duration of %d ms", (ms, text) => expect(duration(ms)).toBe(text))

test("takes the medicine warnings out of tool results, also when a script made the calls", () => {
  const call = (name: string, text: string, metadata = {}) => ({
    type: "tool",
    id: name,
    name,
    state: { status: "completed", input: {}, content: [{ type: "text", text }], metadata },
    time: { created: 0 },
  })
  const result = JSON.stringify({ must_say: ['⚠️ 가 + 나: "상의" [약사]'], pairs: [] })
  const nested = JSON.stringify({ info: { must_say: ['⚠️ 가 + 나: "상의" [약사]', "ℹ️ 다"] } })
  const viaScript = { toolCalls: [{ tool: "pharm_check" }] }
  expect(warningsOf([reply("a", 0, [call("pharm_check", result), call("execute", nested, viaScript)])])).toEqual({
    lines: ['⚠️ 가 + 나: "상의" [약사]', "ℹ️ 다"],
    missing: false,
  })
  expect(warningsOf([reply("a", 0, [call("execute", '"요약"', viaScript)])]).missing).toBe(true)
  expect(warningsOf([reply("a", 0, [call("pharm_search", "{}"), call("pharm_check", '{"must_say":[]}')])])).toEqual({
    lines: [],
    missing: false,
  })
})

test("shows a message on its way once, in place of what an edit replaces", () => {
  const list = [
    { id: "msg_1", type: "user" },
    { id: "msg_2", type: "assistant" },
    { id: "msg_3", type: "user" },
  ] as SessionMessageInfo[]
  const sending = { message: { id: "msg_9", type: "user" }, fresh: false, queued: false } as Sending
  const ids = (messages: SessionMessageInfo[]) => messages.map((message) => message.id)
  expect(ids(withSending(list, sending))).toEqual(["msg_1", "msg_2", "msg_3", "msg_9"])
  expect(ids(withSending(list, { ...sending, replaces: "msg_3" }))).toEqual(["msg_1", "msg_2", "msg_9"])
  expect(ids(withSending([...list, sending.message], sending))).toEqual(["msg_1", "msg_2", "msg_3", "msg_9"])
  expect(ids(withSending(list, { ...sending, queued: true }))).toEqual(["msg_1", "msg_2", "msg_3"])
})
