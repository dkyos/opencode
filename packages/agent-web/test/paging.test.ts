import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { PAGE, withNewest } from "../src/paging"

const messages = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, type: "user", text: "" }) as unknown as SessionMessageInfo)
const page = (from: number, to: number, next: string) => ({ data: messages(from, to).toReversed(), cursor: { next } })

test("a full page says where older messages are, a short one is the whole chat", () => {
  expect(withNewest({ messages: [] }, page(50, 50 + PAGE, "c")).older).toBe("c")
  expect(withNewest({ messages: [] }, page(0, 3, "c"))).toEqual({ messages: messages(0, 3), older: undefined })
})

test("what is shown before the newest page stays, with its own cursor", () => {
  const next = withNewest({ messages: messages(20, 250), older: "old" }, page(60, 60 + PAGE, "new"))
  expect(next).toEqual({ messages: messages(20, 260), older: "old" })
})

test("messages taken back disappear", () => {
  expect(withNewest({ messages: messages(0, 10) }, page(0, 4, "c")).messages).toEqual(messages(0, 4))
})
