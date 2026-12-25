import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createProjects, PREFIX } from "../server/projects"

const workspace = mkdtempSync(join(tmpdir(), "projects-"))
afterAll(() => rmSync(workspace, { recursive: true, force: true }))
const handle = createProjects(workspace)
const call = async (method: string, path: string, body?: BodyInit) => {
  const url = new URL(`http://x${PREFIX}${path}`)
  return (await handle(new Request(url, { method, body }), url)).json()
}

test("edits made while a file uploads are kept", async () => {
  const { id } = await call("POST", "", JSON.stringify({ name: "p", instructions: "OLD" }))
  const gate = Promise.withResolvers<void>()
  const slow = new ReadableStream({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode("a"))
      await gate.promise
      controller.close()
    },
  })
  const upload = call("PUT", `/${id}/files/a.txt`, slow)
  await Bun.sleep(20)
  await call("PATCH", `/${id}`, JSON.stringify({ instructions: "NEW" }))
  gate.resolve()
  expect((await upload).instructions).toBe("NEW")
  await Promise.all([
    call("PATCH", `/${id}`, JSON.stringify({ name: "renamed" })),
    call("PATCH", `/${id}`, JSON.stringify({ description: "described" })),
  ])
  expect(await call("GET", `/${id}`)).toMatchObject({ name: "renamed", description: "described", instructions: "NEW" })
  expect(await Bun.file(join(workspace, "projects", id, "AGENTS.md")).text()).toContain("NEW")
})
