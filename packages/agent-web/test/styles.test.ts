import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createStyles, styleFile, STYLES, type Styles } from "../server/styles"

const data = mkdtempSync(join(tmpdir(), "styles-"))
afterAll(() => rmSync(data, { recursive: true, force: true }))
const handle = createStyles(data, "Korean")
const call = async (method: string, path = "", body?: object) => {
  const url = new URL(`http://x${STYLES}${path}`)
  const res = await handle(new Request(url, { method, body: body && JSON.stringify(body) }), url)
  return { status: res.status, body: (await res.json()) as Styles }
}
const told = () => Bun.file(styleFile(data)).text()

test("what the model reads follows the style in use", async () => {
  expect(await told()).toContain("messenger assistant")
  const made = await call("POST", "", { name: "반말", prompt: "반말로 답해", use: true })
  const id = made.body.active
  expect(await told()).toContain("반말로 답해")
  expect(await told()).toContain("```chart")
  expect(await told()).not.toContain("messenger assistant")

  await call("PATCH", `/${id}`, { prompt: "존댓말로 답해" })
  expect(await told()).toContain("존댓말로 답해")
  // Another start reads what was saved.
  createStyles(data, "Korean")
  expect(await told()).toContain("존댓말로 답해")

  expect((await call("DELETE", `/${id}`)).body.active).toBe("default")
  expect(await told()).toContain("messenger assistant")
})

test("styles that come with the app stay as they are, and empty ones are refused", async () => {
  expect((await call("PATCH", "/default", { prompt: "x" })).status).toBe(403)
  expect((await call("DELETE", "/default")).status).toBe(403)
  expect((await call("POST", "", { name: "x", prompt: " " })).status).toBe(400)
  expect((await call("POST", "/active", { id: "gone" })).status).toBe(404)
})

test("an unreadable list neither stops the start nor gets overwritten", async () => {
  const broken = mkdtempSync(join(tmpdir(), "styles-"))
  await Bun.write(join(broken, "agent-styles.json"), "{oops")
  const url = new URL(`http://x${STYLES}`)
  const res = await createStyles(broken)(new Request(url, { method: "POST", body: '{"name":"a","prompt":"b"}' }), url)
  expect(res.status).toBe(500)
  expect(await Bun.file(join(broken, "agent-styles.json")).text()).toBe("{oops")
  expect(await Bun.file(styleFile(broken)).exists()).toBe(true)
  rmSync(broken, { recursive: true, force: true })
})
