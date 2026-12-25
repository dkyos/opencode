import { expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@opencode/client"
import { delegated, warningsOf, type Subagent } from "../src/turns"

const reply = (...content: object[]) => ({ type: "assistant", content }) as unknown as SessionMessageAssistant
const done = (name: string, text: string, metadata = {}) => ({
  type: "tool",
  name,
  state: { status: "completed", input: {}, content: [{ type: "text", text }], metadata },
})

test("finds a medicine warning two subagents down, and survives one that refers to itself", () => {
  const agents = new Map([
    ["a", { messages: [reply(done("subagent", "", { sessionID: "b" }))] }],
    ["b", { messages: [reply(done("pharm_check", '{"must_say": ["⚠️ 알레르기"]}'), done("subagent", "", { sessionID: "a" }))] }],
  ]) as unknown as Map<string, Subagent>
  const messages = [reply(done("subagent", "", { sessionID: "a" }))]
  expect(warningsOf([...messages, ...delegated(messages, agents)]).lines).toEqual(["⚠️ 알레르기"])
})
