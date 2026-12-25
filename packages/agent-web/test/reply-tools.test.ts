import { Database } from "bun:sqlite"
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { find } from "../server/search"
import { hasVoice, RATE, wav } from "../src/audio"
import { splitQuote, withQuote } from "../src/quote"
import { plainText } from "../src/share"

const folder = mkdtempSync(join(tmpdir(), "search-"))
afterAll(() => rmSync(folder, { recursive: true }))

test("finds conversations by what was said, not by what surrounds it in the database", () => {
  const db = new Database(join(folder, "opencode-test.db"))
  db.run("CREATE TABLE session_v2 (id TEXT, parent_id TEXT, title TEXT, time_archived INTEGER, time_updated INTEGER)")
  db.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT)")
  const chat = (id: string, title: string, messages: object[], parent: string | null = null, archived: number | null = null) => {
    db.run("INSERT INTO session_v2 VALUES (?, ?, ?, ?, 1)", [id, parent, title, archived])
    messages.forEach((data, i) =>
      db.run("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)", [
        `${id}-${i}`,
        id,
        "text" in data ? "user" : "assistant",
        i,
        i,
        JSON.stringify(data),
      ]),
    )
  }
  chat("a", "두통", [{ text: "타이레놀을 먹었어" }, { content: [{ type: "text", text: '**100%** "안전"하지는 않아요' }] }])
  chat("b", "생각", [{ content: [{ type: "reasoning", text: "타이레놀" }, { type: "text", text: "네" }] }])
  chat("c", "하위", [{ text: "타이레놀" }], "a")
  chat("d", "보관", [{ text: "타이레놀" }], null, 1)
  chat("e", "타이레놀 문의", [{ text: "하나" }, { text: "둘" }])
  db.close()
  const ids = (query: string) => find(folder, query).map((item) => item.sessionID)
  expect(ids("타이레놀")).toEqual(["e", "a"])
  expect(find(folder, "먹었어 타이레놀")).toEqual([
    { sessionID: "a", title: "두통", messageID: "a-0", before: "타이레놀을 ", match: "먹었어", after: "" },
  ])
  expect(ids('100% "안전"')).toEqual(["a"])
  expect(ids("%%")).toEqual([])
  expect(ids("하")).toEqual([])
  expect(find(join(folder, "none"), "타이레놀")).toEqual([])
})

test("a quote survives the trip through the message text", () => {
  expect(splitQuote(withQuote("첫 줄\n\n둘째 줄", "무슨 뜻이야?\n자세히"))).toEqual({
    quote: "첫 줄\n\n둘째 줄",
    text: "무슨 뜻이야?\n자세히",
  })
  expect(splitQuote("그냥 질문")).toEqual({ text: "그냥 질문" })
  expect(splitQuote("> 0보다 큰가?")).toEqual({ text: "> 0보다 큰가?" })
})

test("shares a reply without Markdown's marks", () => {
  expect(plainText("## 제목\n\n- **굵게** 한 `코드`\n- [링크](https://a.b/c)\n\n| 약 | 용량 |\n|---|---|\n| A | 2*3*4 |")).toBe(
    "제목\n\n• 굵게 한 코드\n• 링크 (https://a.b/c)\n\n약 / 용량\nA / 2*3*4",
  )
  expect(plainText("앞\n```js\nconst a = `**b**`\n```")).toBe("앞\nconst a = `**b**`")
})

test("tells a voice from silence and steady noise", () => {
  const make = (level: (second: number) => number) =>
    Float32Array.from({ length: RATE * 2 }, (_, i) => Math.sin(i * 0.3) * level(i / RATE))
  expect(hasVoice(make(() => 0))).toBe(false)
  expect(hasVoice(make(() => 0.05))).toBe(false)
  expect(hasVoice(make((second) => (second % 0.5 < 0.3 ? 0.1 : 0.002)))).toBe(true)
  expect(hasVoice(new Float32Array(100))).toBe(false)
  expect(wav(new Float32Array(4)).length).toBe(52)
})
