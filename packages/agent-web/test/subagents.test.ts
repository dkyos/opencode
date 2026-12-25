import { expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@opencode/client"
import { delegated, type Subagent } from "../src/turns"

const reply = (id: string, child: string) =>
  ({
    id,
    type: "assistant",
    content: [{ type: "tool", name: "subagent", state: { status: "completed", input: {}, content: [], metadata: { sessionID: child } } }],
  }) as unknown as SessionMessageAssistant

test("finds replies two subagents down, and survives one that refers to itself", () => {
  const agents = new Map([
    ["a", { messages: [reply("from a", "b")] }],
    ["b", { messages: [reply("from b", "a")] }],
  ]) as unknown as Map<string, Subagent>
  expect(delegated([reply("root", "a")], agents).map((message) => message.id)).toEqual(["from a", "from b"])
})
