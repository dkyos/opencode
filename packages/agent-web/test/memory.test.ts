import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Run } from "../server/flows"
import { createMemory, MEMORY, type Memories, parseFound } from "../server/memory"

function setup() {
  const data = mkdtempSync(join(tmpdir(), "memory-"))
  const db = new Database(join(data, "opencode.db"))
  db.run("CREATE TABLE session_v2 (id TEXT, parent_id TEXT, time_archived INTEGER)")
  db.run("CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT, time_created INTEGER, seq INTEGER)")
  const say = (session: string, text: string, at = Date.now()) => {
    db.run("INSERT INTO session_v2 VALUES (?, NULL, NULL)", [session])
    db.run("INSERT INTO session_message VALUES (?, 'user', ?, ?, 1)", [session, JSON.stringify({ text }), at])
  }
  const runs: Run[] = []
  const flows = {
    launch: (of: object) => (runs.push({ id: `r${runs.length}`, state: "running", output: "", ...of } as Run), runs.at(-1)!),
    run: (id: string) => runs.find((run) => run.id === id),
  }
  const handle = createMemory(data, () => flows)
  const call = async (path = "", method = "GET", body?: object) => {
    const url = new URL(`http://x${MEMORY}${path}`)
    return (await handle(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url)).json() as Promise<Memories & { error?: string }>
  }
  const finish = (state: Run["state"], output = "") => void Object.assign(runs.at(-1)!, { state, output, ended: 1 })
  return { say, runs, call, finish }
}

test("a look through the chats suggests, and the user decides", async () => {
  const { say, runs, call, finish } = setup()
  say("ses_a", "보고서는 늘 표로 주세요", Date.now() - 2000)
  say("ses_b", "저는 기획팀이에요", Date.now() - 1000)
  say("ses_flow_x", "에이전트가 쓴 지시")
  expect((await call("/find", "POST")).looking).toBe(true)
  expect(runs[0]!.bare).toBe(true)
  expect(runs[0]!.steps[0]!.text).toContain('{"number":1,"text":"보고서는 늘 표로 주세요"}')
  expect(runs[0]!.steps[0]!.text).not.toContain("에이전트가 쓴 지시")
  expect((await call("/find", "POST")).error).toBeDefined()

  finish("done", '{"memories": [{"text": "기획팀에서 일한다", "from": 2}, {"text": "근거 없음", "from": 7}]}')
  const found = await call()
  expect(found.looking).toBe(false)
  expect(found.memories.map(({ text, active, session }) => ({ text, active, session }))).toEqual([{ text: "기획팀에서 일한다", active: false, session: "ses_b" }])
  expect((await call()).memories).toHaveLength(1)

  // What was looked through is not looked through again.
  const again = await call("/find", "POST")
  expect([again.looking, runs.length, again.note]).toEqual([false, 1, "지난번 이후로 새로 하신 말이 없어요."])
})

test("a look that failed can be repeated", async () => {
  const { say, runs, call, finish } = setup()
  say("ses_a", "표로 주세요")
  await call("/find", "POST")
  finish("done", "no json")
  expect((await call()).note).toContain("읽지 못했어요")
  await call("/find", "POST")
  finish("failed")
  expect((await call()).looking).toBe(false)
  expect((await call("/find", "POST")).looking).toBe(true)
  expect(runs).toHaveLength(3)
  expect(() => parseFound("{}", [])).toThrow()
})
