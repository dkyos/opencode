import { expect, test } from "bun:test"
import { createAdmin } from "../src/admin"
import { createFront } from "../src/front"
import { createKeys, newKey } from "../src/keys"
import { createService } from "../src/service"
import { hub } from "./fixture"

async function setup() {
  const parts = await hub()
  await parts.members.recover(["boss@x.com"])
  await parts.members.add("a@x.com, b@x.com")
  const front = createFront(parts)
  const admin = createAdmin({ ...parts, app: "http://app.test" })
  const service = createService({ ...parts, serviceKey: "service", relay: async () => new Response("relayed") })
  const cellOf = async (email: string) => (await parts.members.find(email))!.cell
  const get = (email: string, path = "/", headers: Record<string, string> = {}) =>
    front(new Request(`http://app.test${path}`, { headers: { "test-user": email, ...headers } }))
  const press = (email: string, path: string, form: Record<string, string>, site = "same-origin") =>
    admin(
      new Request(`http://admin.test${path}`, {
        method: "POST",
        body: new URLSearchParams(form),
        headers: { "test-user": email, "sec-fetch-site": site },
      }),
    )
  const call = (key: string, path: string, init: RequestInit = {}) =>
    service(new Request(`http://hub.test${path}`, { ...init, headers: { authorization: `Bearer ${key}` } }))
  const act = async (email: string, whom: string, name: string, form: Record<string, string> = {}, site?: string) =>
    press(email, `/people/${await cellOf(whom)}/${name}`, form, site)
  return { ...parts, front, admin, service, cellOf, get, press, act, call }
}

test("everybody reaches their own cell only, which learns who asks from the hub alone", async () => {
  const { get, cellOf, keys } = await setup()
  const res = await get("a@x.com", "/api/session", {
    cookie: "GCP_IAP=secret",
    authorization: "Basic x",
    "x-goog-iap-jwt-assertion": "secret",
    "x-agent-user": "forged",
  })
  expect(res.headers.get("set-cookie")).toBeNull()
  expect(res.headers.get("x-kept")).toBe("1")
  const { cell, path, headers } = (await res.json()) as { cell: string; path: string; headers: Record<string, string> }
  expect([cell, path]).toEqual([await cellOf("a@x.com"), "/api/session"])
  expect(headers.cookie ?? headers.authorization ?? headers["x-goog-iap-jwt-assertion"]).toBeUndefined()
  expect(await keys.read(`cell:${cell}`, headers["x-agent-user"]!)).toBe("a@x.com")
  // Good for this cell and nothing else.
  expect(await keys.read(`cell:${await cellOf("b@x.com")}`, headers["x-agent-user"]!)).toBeUndefined()
  expect(await keys.read("connect", headers["x-agent-user"]!)).toBeUndefined()
  expect(await (await createKeys(await newKey())).read(`cell:${cell}`, headers["x-agent-user"]!)).toBeUndefined()
  expect(((await (await get("b@x.com")).json()) as { cell: string }).cell).toBe(await cellOf("b@x.com"))
})

test("who is not a member starts nothing", async () => {
  const { get, front, steps } = await setup()
  expect((await get("stranger@x.com")).status).toBe(403)
  expect((await front(new Request("http://app.test/"))).status).toBe(401)
  expect(steps).toEqual([])
})

test("a cell reads and writes its own state only", async () => {
  const { members, cellOf, call } = await setup()
  const [a, b] = [await cellOf("a@x.com"), await cellOf("b@x.com")]
  const [keyA, keyB] = [await members.key(a), await members.key(b)]
  const up = (key: string, cell: string, match: string, name = "agent%2Fstate.tar.gz") =>
    call(key, `/upload/storage/v1/b/${cell}/o?uploadType=media&name=${name}&ifGenerationMatch=${match}`, {
      method: "POST",
      body: "state of a",
    })
  const down = (key: string, cell: string) => call(key, `/storage/v1/b/${cell}/o/agent%2Fstate.tar.gz?alt=media`)
  const { generation } = (await (await up(keyA, a, "0")).json()) as { generation: string }
  expect((await up(keyA, a, "0")).status).toBe(412)
  expect((await up(keyA, a, generation)).status).toBe(200)
  expect(await (await down(keyA, a)).text()).toBe("state of a")

  for (const res of [
    await down(keyB, a),
    await up(keyB, a, "0"),
    await up(keyA, a, "0", "..%2F..%2Fsign.pem"),
    await up(keyA, "..", "0"),
    await down("", a),
    await down(`${a}.guess`, a),
  ])
    expect(res.status).toBe(403)
  expect((await down(keyB, b)).status).toBe(404)
  expect((await call(keyB, "/members?email=a@x.com")).status).toBe(403)
  expect(await (await call("service", "/members?email=A@x.com")).json()).toEqual({ active: true })

  // A new key ends the one before.
  await members.key(a)
  expect((await down(keyA, a)).status).toBe(403)
})

test("a token for the connections names the owner of the cell", async () => {
  const { members, cellOf, call, keys } = await setup()
  const res = await call(await members.key(await cellOf("a@x.com")), "/token", { method: "POST" })
  const token = await res.text()
  expect(await keys.read("connect", token)).toBe("a@x.com")
  expect(await keys.read("login", token)).toBeUndefined()
})

test("someone switched off is out at once, may save, and then has no key; and can come back", async () => {
  const { act, get, cellOf, members, steps, call } = await setup()
  const cell = await cellOf("a@x.com")
  await get("a@x.com")
  const key = await members.key(cell)
  steps.length = 0
  await act("boss@x.com", "a@x.com", "stop")
  expect(steps[0]).toBe(`stop ${cell}`)
  expect((await get("a@x.com")).status).toBe(403)
  expect((await call(key, "/token", { method: "POST" })).status).toBe(403)
  expect(members.key(cell)).rejects.toThrow("closed")
  await act("boss@x.com", "a@x.com", "resume")
  expect(((await (await get("a@x.com")).json()) as { cell: string }).cell).toBe(cell)
})

test("only admins manage members, from the page itself, and one always stays", async () => {
  const { act, admin, members } = await setup()
  expect((await act("a@x.com", "a@x.com", "role", { role: "admin" })).status).toBe(403)
  // A page made by the agent of an admin is at the app's address, which shares the site.
  for (const site of ["same-site", "cross-site", "none"])
    expect((await act("boss@x.com", "a@x.com", "role", { role: "admin" }, site)).status).toBe(403)
  expect((await members.find("a@x.com"))!.role).toBe("member")
  expect(await (await act("boss@x.com", "boss@x.com", "role", { role: "member" })).text()).toContain("한 명 이상")
  await act("boss@x.com", "a@x.com", "role", { role: "admin" })
  const both = await Promise.all([
    act("a@x.com", "boss@x.com", "role", { role: "member" }),
    act("boss@x.com", "a@x.com", "role", { role: "member" }),
  ])
  expect(both.map((res) => res.status).sort()).toEqual([303, 400])
  const page = await (
    await admin(new Request("http://admin.test/people", { headers: { "test-user": "boss@x.com" } }))
  ).text()
  expect(page.includes("b@x.com")).toBe((await members.find("boss@x.com"))!.role === "admin")
})

test("adding people", async () => {
  const { members } = await setup()
  expect(await members.add("C@x.com;a@x.com\nd@x.com")).toEqual(["c@x.com", "d@x.com"])
  expect((await members.find("c@X.com"))!.cell).not.toBe((await members.find("d@x.com"))!.cell)
  expect(members.add("nobody <script>")).rejects.toThrow("이메일")
  expect(await members.add(Array.from({ length: 500 }, (_, i) => `p${i}@x.com`).join(" "))).toHaveLength(500)
  expect(await members.list()).toHaveLength(505)
})
