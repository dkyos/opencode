import { afterAll, expect, test } from "bun:test"
import { createMembers } from "../src/members"
import { outdated } from "../src/objects"
import { createWakes } from "../src/wakes"
import { hub } from "./fixture"

const MINUTE = 60_000

async function setup() {
  const parts = await hub()
  await parts.members.recover(["boss@x.com"])
  await parts.members.add("a@x.com")
  const { cell } = (await parts.members.find("a@x.com"))!
  const calls: { path: string; user: string | undefined; pass: string | null }[] = []
  const answer = { status: 200, next: undefined as number | undefined }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const user = await parts.keys.read(`cell:${cell}`, req.headers.get("x-agent-user") ?? "")
      calls.push({ path: `${req.method} ${new URL(req.url).pathname}`, user, pass: req.headers.get("x-pass") })
      if (answer.next !== undefined) await wakes.set(cell, answer.next)
      return new Response("", { status: answer.status })
    },
  })
  servers.push(server)
  const wakes = createWakes({ ...parts, reach: async () => ({ url: server.url, headers: { "x-pass": "yes" } }) })
  return { ...parts, cell, calls, answer, wakes }
}
const servers: ReturnType<typeof Bun.serve>[] = []
afterAll(() => servers.forEach((server) => void server.stop(true)))

test("a cell is woken once when it is due, and again at the time it names then", async () => {
  const { wakes, cell, calls, answer } = await setup()
  const now = Date.now()
  await wakes.set(cell, now + MINUTE)
  expect(await wakes.tick(1000, now)).toBe(0)
  answer.next = now + 60 * MINUTE
  await Promise.all([wakes.tick(1000, now + 2 * MINUTE), wakes.tick(1000, now + 2 * MINUTE)])
  expect(calls).toEqual([{ path: "POST /agent-api/wake", user: "a@x.com", pass: "yes" }])
  expect(await wakes.tick(1000, now + 59 * MINUTE)).toBe(0)
  expect(await wakes.tick(1000, now + 61 * MINUTE)).toBe(1)
})

test("one that fails is tried again later, and later still", async () => {
  const { wakes, cell, calls, answer } = await setup()
  const now = Date.now()
  answer.status = 503
  await wakes.set(cell, now)
  await wakes.tick(1000, now)
  expect(await wakes.tick(1000, now + 4 * MINUTE)).toBe(0)
  await wakes.tick(1000, now + 6 * MINUTE)
  expect(calls).toHaveLength(2)
  expect(await wakes.tick(1000, now + 9 * MINUTE)).toBe(0)
  expect(await wakes.tick(1000, now + 11 * MINUTE)).toBe(1)
})

test("nobody's cell is woken who may not use the app", async () => {
  const { wakes, cell, calls, members } = await setup()
  await members.change("a@x.com", { active: false })
  await wakes.set(cell, 1)
  await wakes.tick(1000)
  expect(calls).toHaveLength(0)
  expect(await wakes.tick(1000)).toBe(0)
})

test("changes of two processes to a person do not undo each other", async () => {
  const { store, members } = await setup()
  const other = createMembers(store)
  const before = (await members.find("a@x.com"))!
  await Promise.all([
    other.saw(before),
    members.change("a@x.com", { active: false }),
    other.change("a@x.com", { limits: { day: 1 } }),
  ])
  expect(await members.find("a@x.com")).toMatchObject({ active: false, limits: { day: 1 }, seen: expect.any(Number) })
})

test("while a cell is being stopped nobody gets to it", async () => {
  const { members, cells, keys, check, audit, steps } = await setup()
  const { createFront } = await import("../src/front")
  const front = createFront({ check, members, cells, keys, audit })
  const go = () => front(new Request("http://app.test/", { headers: { "test-user": "a@x.com" } }))
  await members.change("a@x.com", { halt: Date.now() + MINUTE })
  expect((await go()).status).toBe(503)
  expect(steps).toEqual([])
  await members.change("a@x.com", { halt: Date.now() - 1 })
  expect((await go()).status).toBe(200)
})

test("versions: the last five, the one in use, and the last of each day for two weeks", () => {
  const now = Date.parse("2026-12-26T03:00:00Z")
  const hour = 60 * MINUTE
  const versions = Array.from({ length: 24 * 20 }, (_, i) => ({
    generation: String(1000 - i),
    at: now - i * hour,
    size: 1,
    current: i === 100,
  }))
  const gone = new Set(outdated(versions, now).map((item) => item.generation))
  const kept = versions.filter((item) => !gone.has(item.generation))
  expect(kept.slice(0, 5)).toEqual(versions.slice(0, 5))
  expect(kept.some((item) => item.current)).toBe(true)
  expect(kept).toHaveLength(5 + 1 + 14)
})
