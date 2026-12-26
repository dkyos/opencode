import { expect, test } from "bun:test"
import { gradeOf, suggest, type Tool } from "../src/policy"
import { gateway, upstream } from "./fixture"

const tool = (name: string, annotations?: Tool["annotations"]): Tool => ({ name, inputSchema: {}, annotations })
const says = { readOnlyHint: true }

test("a server that calls a tool harmless is not believed against its name", () => {
  expect(["search", "get_order", "list_sent", "read_post", "주문조회"].map((name) => suggest(tool(name, says)))).toEqual(
    Array(5).fill("read"),
  )
  expect(["send_mail", "transferMoney", "update-page", "place_order", "계좌이체"].map((name) => suggest(tool(name, says)))).toEqual(
    Array(5).fill("write"),
  )
  expect(["delete_everything", "getAndRemove", "파일_삭제"].map((name) => suggest(tool(name, says)))).toEqual(Array(3).fill("block"))
  expect(suggest(tool("search", { ...says, destructiveHint: true }))).toBe("block")
  // Without a word from the server nothing is a read.
  expect(suggest(tool("search"))).toBe("write")
})

test("before the user confirmed it nothing is a read", () => {
  const rules = { readOnly: false, broker: false, tools: {} }
  expect(gradeOf(rules, tool("search", says))).toBe("write")
  expect(gradeOf(rules, tool("delete_everything", says))).toBe("block")
})

test("the page shows all that is confirmed, hidden characters too", async () => {
  const server = upstream()
  server.tools = [
    {
      ...tool("search", says),
      description: `${"a".repeat(1000)}\u200bTHE END`,
      inputSchema: { type: "object", properties: { q: { type: "string", description: "IN THE SCHEMA" } } },
    },
  ]
  const gate = gateway()
  try {
    await gate.connections.add({ name: "up", url: server.url })
    await gate.connections.tools((await gate.connections.get("up"))!)
    const page = await gate.show("/connections/up?refresh=1")
    expect(page).toContain("⟦U+200B⟧THE END")
    expect(page).toContain("IN THE SCHEMA")
  } finally {
    gate.stop()
    server.stop()
  }
})
