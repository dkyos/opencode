import { expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@opencode/client"
import { sourcesOf } from "../src/sources"

const reply = (...parts: { name: string; input?: object; text?: string; metadata?: object }[]) => [
  {
    type: "assistant",
    content: parts.map((part) => ({
      type: "tool",
      name: part.name,
      state: {
        status: "completed",
        input: part.input ?? {},
        content: [{ type: "text", text: part.text ?? "" }],
        metadata: part.metadata,
      },
    })),
  } as unknown as SessionMessageAssistant,
]

test("lists found and opened pages once, those named in the reply first", () => {
  const messages = reply(
    { name: "websearch", text: "## [A [1]](https://a.example/x)\nPublished: 2026\n\nbody\n\n## [B](https://www.b.example/y)" },
    { name: "webfetch", input: { url: "https://a.example/x#part" } },
  )
  expect(sourcesOf(messages, "자세히: https://www.b.example/y")).toEqual([
    { url: "https://www.b.example/y", title: "B", site: "b.example" },
    { url: "https://a.example/x", title: "A [1]", site: "a.example" },
  ])
})

test("reads searches made from a script", () => {
  const messages = reply({
    name: "execute",
    text: '[{"url": "https://c.example/", "title": "C \\"q\\""}]',
    metadata: { toolCalls: [{ tool: "websearch" }] },
  })
  expect(sourcesOf(messages)).toEqual([{ url: "https://c.example/", title: 'C "q"', site: "c.example" }])
})

test("never links anything but web addresses", () => {
  expect(sourcesOf(reply({ name: "webfetch", input: { url: "javascript:alert(1)" } }, { name: "webfetch" }))).toEqual([])
})
