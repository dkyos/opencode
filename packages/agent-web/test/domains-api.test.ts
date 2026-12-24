import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDomains } from "../server/domains-api"
import { seedPharm } from "./fixture"

const folder = mkdtempSync(join(tmpdir(), "domains-"))
seedPharm(join(folder, "pharm.sqlite"))
const root = join(import.meta.dir, "../domains")
const handle = createDomains({ root, data: folder, state: folder })
afterAll(() => rmSync(folder, { recursive: true, force: true }))

async function call(method: string, path: string, body?: unknown, api = handle) {
  const url = new URL(`http://test/agent-api${path}`)
  const res = await api(new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }), url)
  return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() }
}

test("lists the packs with the date and size of their data, or that it is missing", async () => {
  expect((await call("GET", "/domains")).body).toMatchObject([
    { id: "pharm", ready: true, date: "2026-12-23", counts: [{ label: "제품", value: 4 }, {}, {}, {}] },
  ])
  const bare = createDomains({ root, data: join(folder, "none"), state: join(folder, "bare") })
  expect((await call("GET", "/domains", undefined, bare)).body).toMatchObject([{ id: "pharm", ready: false }])
  expect((await call("GET", "/health", undefined, bare)).status).toBe(200)
})

test("finds products the way the agent does", async () => {
  expect((await call("GET", `/domains/pharm/search?q=${encodeURIComponent("타이레놀 500mg")}`)).body).toMatchObject({
    products: [{ seq: "1" }],
  })
})

test("adds, changes and deletes records, and tells which ones no check can use", async () => {
  const added = await call("POST", "/health", { kind: "medicine", name: "타이레놀" })
  expect(added.cache).toBe("no-store")
  expect(added.body.medicines).toMatchObject([{ name: "타이레놀", checked_as: null }])
  const id = added.body.medicines[0].id
  expect((await call("POST", "/health", { id, seq: "1", ended: "" })).body.medicines).toMatchObject([
    { id, checked_as: ["아세트아미노펜"] },
  ])
  expect((await call("PATCH", "/health", { birth: "1960", pregnancy: "not_applicable" })).body.person).toMatchObject({
    birth: "1960",
    pregnancy: "not_applicable",
  })
  expect((await call("DELETE", `/health/${id}`)).body.medicines).toEqual([])
})

test("refuses bad input and saves nothing", async () => {
  expect((await call("POST", "/health", { kind: "other", name: "약" })).status).toBe(400)
  expect((await call("POST", "/health", { kind: "medicine", name: "약", seq: "404" })).status).toBe(400)
  expect((await call("POST", "/health", { kind: "medicine", name: "약", started: "어제" })).status).toBe(400)
  expect((await call("PATCH", "/health", { birth: "어제" })).status).toBe(400)
  expect((await call("DELETE", "/health/999")).status).toBe(400)
  expect((await call("GET", "/health")).body.medicines).toEqual([])
})
