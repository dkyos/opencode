import { expect, test } from "bun:test"
import { createAdmin } from "../src/admin"
import { STATE } from "../src/service"
import { DEFAULTS } from "../src/usage"
import { hub } from "./fixture"

async function setup() {
  const parts = await hub()
  await parts.members.recover(["boss@x.com"])
  await parts.members.add("a@x.com, b@x.com")
  const admin = createAdmin({ ...parts, app: "http://app.test" })
  const member = async (email: string) => (await parts.members.find(email))!
  const { cell } = await member("a@x.com")
  const press = (path: string, form: Record<string, string> = {}) =>
    admin(
      new Request(`http://admin.test${path}`, {
        method: "POST",
        body: new URLSearchParams(form),
        headers: { "test-user": "boss@x.com", "sec-fetch-site": "same-origin" },
      }),
    )
  const act = (name: string, form?: Record<string, string>) => press(`/people/${cell}/${name}`, form)
  const look = async (path: string) =>
    (await admin(new Request(`http://admin.test${path}`, { headers: { "test-user": "boss@x.com" } }))).text()
  const save = (text: string) => parts.objects.put(cell, STATE, new Response(text))
  const state = async () => {
    const found = await parts.objects.find(cell, STATE)
    return found && new Response(await found.body()).text()
  }
  const acts = async () => (await parts.audit.list()).map((item) => item.act)
  return { ...parts, cell, member, press, act, look, save, state, acts }
}

test("the data of someone who left is given out for a reason, deleted with their email, and all of it is on record", async () => {
  const { act, save, state, acts, member, steps, cell, look, members, audit } = await setup()
  await save("chats")
  // Nothing of it while they work here.
  expect((await act("export", { reason: "업무 인계 때문에" })).status).toBe(400)
  expect((await act("delete", { confirm: "a@x.com" })).status).toBe(400)
  await act("stop")
  expect((await act("export", { reason: " " })).status).toBe(400)
  expect(await (await act("export", { reason: "업무 인계 때문에" })).text()).toBe("chats")
  expect((await audit.list()).find((item) => item.act === "data.export")).toMatchObject({
    by: "boss@x.com",
    whom: "a@x.com",
    note: "업무 인계 때문에",
  })
  expect((await act("remove")).status).toBe(400)
  expect((await act("delete", { confirm: "b@x.com" })).status).toBe(400)
  expect(await state()).toBe("chats")
  expect((await act("delete", { confirm: "A@x.com " })).status).toBe(303)
  expect(await state()).toBeUndefined()
  expect(steps).toContain("forget a@x.com")
  expect(steps).toContain(`clear ${cell}`)
  expect((await act("remove")).status).toBe(303)
  expect(await member("a@x.com")).toBeUndefined()
  expect(await acts()).toEqual(["member.remove", "data.delete", "data.export", "member.stop"])
  expect(await look("/audit")).toContain("데이터 삭제 · a@x.com")
  // Whoever comes back starts anew.
  await members.add("a@x.com")
  expect((await member("a@x.com")).cell).not.toBe(cell)
})

test("an older version comes back, and the one before stays", async () => {
  const { act, save, state, objects, cell, steps } = await setup()
  await save("old")
  const [old] = await objects.versions(cell, STATE)
  await save("new")
  await act("restore", { generation: old!.generation })
  expect(await state()).toBe("old")
  expect(steps).toEqual([`stop ${cell}`, `clear ${cell}`])
  expect(await objects.versions(cell, STATE)).toHaveLength(3)
  expect((await act("restore", { generation: "../../x" })).status).toBe(400)
})

test("data is deleted by itself only after the days set, and only of who left", async () => {
  const { act, save, state, care, usage, members, member, audit } = await setup()
  await save("chats")
  await act("stop")
  const ago = async (days: number) => members.change("a@x.com", { left: Date.now() - days * 24 * 60 * 60_000 })
  await ago(1000)
  await care.sweep()
  expect(await state()).toBe("chats")
  await usage.change({ ...DEFAULTS, keep: 30 })
  await ago(29)
  await care.sweep()
  expect(await state()).toBe("chats")
  await members.change("a@x.com", { left: Date.now() - 31 * 24 * 60 * 60_000, active: true })
  await care.sweep()
  expect(await state()).toBe("chats")
  await members.change("a@x.com", { active: false })
  await care.sweep()
  expect(await state()).toBeUndefined()
  expect((await audit.list())[0]).toMatchObject({ act: "data.delete", by: "자동" })
  expect((await member("a@x.com")).active).toBe(false)
})

test("versions: the last few and one for each day are kept", async () => {
  const { objects, cell, save, state } = await setup()
  for (let i = 0; i < 12; i++) await save(`v${i}`)
  expect(await objects.versions(cell, STATE)).toHaveLength(5)
  expect(await state()).toBe("v11")
})

test("the pages show use and limits, escaped, and the settings change them", async () => {
  const { press, act, look, usage, members, member, cell, audit } = await setup()
  await usage.add(await member("a@x.com"), { cost: 4.5, calls: 3, input: 10, output: 5 }, "ai/<m>")
  const home = await look("/")
  expect(home).toContain("$4.50")
  expect(home).toContain("한도에 가까워요")
  const person = await look(`/people/${cell}`)
  expect(person).toContain("ai/&#60;m&#62;")
  expect(await (await press("/people", { find: '"><script>' })).text()).not.toContain("<script>")
  await act("limits", { day: "9", month: "" })
  expect((await member("a@x.com")).limits).toEqual({ day: 9 })
  expect((await act("limits", { day: "-1" })).status).toBe(400)
  expect((await press("/settings", { day: "1", month: "2", company: "x", keep: "0" })).status).toBe(400)
  await press("/settings", { day: "1", month: "2", company: "3", keep: "30" })
  expect(await usage.settings()).toEqual({ day: 1, month: 2, company: 3, keep: 30 })
  expect((await audit.list()).map((item) => item.act)).toEqual(["limit.all", "limit.member"])
  await members.add(Array.from({ length: 500 }, (_, i) => `p${i}@y.com`).join(" "))
  const started = performance.now()
  expect(await look("/people?page=11")).toContain('aria-current="page"')
  expect(performance.now() - started).toBeLessThan(500)
  for (const path of ["/data", "/settings", "/audit"]) expect(await look(path)).toContain("<h1>")
})

test("who signs in without being a member asks, and gets a cell only once an admin says yes", async () => {
  const { press, look, members, member, steps, acts, ...parts } = await setup()
  const { createFront } = await import("../src/front")
  const front = createFront({ ...parts, members })
  const go = (email: string) => front(new Request("http://app.test/", { headers: { "test-user": email } }))
  expect(await (await go("new@y.com")).text()).toContain("사용을 신청했어요")
  await Promise.all([go("new@y.com"), go("other@y.com"), go("other@y.com")])
  expect((await members.requests()).map((item) => item.email).sort()).toEqual(["new@y.com", "other@y.com"])
  expect(steps).toEqual([])
  expect(await member("new@y.com")).toBeUndefined()
  expect(await look("/")).toContain("사용 신청 2건")
  expect(await look("/people")).toContain("other@y.com")

  expect((await press("/people/answer", { email: "new@y.com", answer: "yes" })).status).toBe(303)
  expect(await member("new@y.com")).toMatchObject({ role: "member", active: true })
  expect((await go("new@y.com")).status).toBe(200)
  await press("/people/answer", { email: "other@y.com", answer: "no" })
  expect(await (await go("other@y.com")).text()).toContain("거절")
  // Neither twice, nor for somebody who never asked.
  expect((await press("/people/answer", { email: "other@y.com", answer: "yes" })).status).toBe(400)
  expect((await press("/people/answer", { email: "nobody@y.com", answer: "yes" })).status).toBe(400)
  expect(await members.requests()).toEqual([])
  expect((await acts()).filter((act) => act.startsWith("member."))).toEqual([
    "member.decline",
    "member.allow",
    "member.ask",
    "member.ask",
  ])
  // An admin who changes their mind adds them.
  await members.add("other@y.com")
  expect((await go("other@y.com")).status).toBe(200)
})

test("a stranger cannot fill the list without end", async () => {
  const { members } = await setup()
  for (let i = 0; i < 200; i++) await members.ask(`s${i}@y.com`)
  expect(await members.ask("late@y.com")).toBe("full")
  expect(await members.ask("s0@y.com")).toBe("waiting")
  expect(await members.requests()).toHaveLength(200)
})
