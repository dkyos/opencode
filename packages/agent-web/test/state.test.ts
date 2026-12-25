import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onlyChanged } from "../server/state"

// A bucket with generations, and instances as processes of their own: server/state.ts keeps one instance's state.
const objects = new Map<string, { body: ArrayBuffer; generation: number }>()
let generation = 1000
let uploadDelay = 0
/** Requests answered with 503, by "METHOD object". */
const broken = new Map<string, number>()
const bucket = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const target = `${req.method} ${url.searchParams.get("name") ?? decodeURIComponent(url.pathname.split("/o/")[1] ?? "")}`
    const left = broken.get(target) ?? 0
    if (left) return broken.set(target, left - 1), new Response("", { status: 503 })
    if (url.pathname.startsWith("/upload/")) {
      const name = url.searchParams.get("name")!
      const body = await req.arrayBuffer()
      if (name.endsWith(".gz")) await Bun.sleep(uploadDelay)
      const match = url.searchParams.get("ifGenerationMatch")
      if (match !== null && match !== String(objects.get(name)?.generation ?? 0)) return new Response("", { status: 412 })
      objects.set(name, { body, generation: ++generation })
      return Response.json({ generation: String(generation) })
    }
    const name = decodeURIComponent(url.pathname.split("/o/")[1]!)
    const found = objects.get(name)
    if (req.method === "DELETE") return objects.delete(name), new Response(null, { status: 204 })
    if (!found) return new Response("", { status: 404 })
    if (url.searchParams.get("alt") !== "media") return Response.json({ generation: String(found.generation) })
    return new Response(found.body, { headers: { "x-goog-generation": String(found.generation) } })
  },
})
const root = realpathSync(mkdtempSync(join(tmpdir(), "state-")))
const running: Bun.Subprocess[] = []
afterAll(() => {
  running.forEach((proc) => proc.kill("SIGKILL"))
  void bucket.stop(true)
  rmSync(root, { recursive: true })
})

/** Runs `code` as one instance with its own temp folder; archives hold absolute paths, so the workspace is shared. */
function instance(name: string, work: string, code: string) {
  const temp = join(root, `${work}-${name}`)
  mkdirSync(temp, { recursive: true })
  mkdirSync(join(root, work), { recursive: true })
  const proc = Bun.spawn(
    [process.execPath, "-e", `const State = await import(${JSON.stringify(join(import.meta.dir, "../server/state.ts"))})
      const file = ${JSON.stringify(join(root, work, "chat.txt"))}
      const read = () => Bun.file(file).text()
      ${code}`],
    {
      env: {
        ...process.env,
        TMPDIR: temp,
        XDG_DATA_HOME: join(root, `${work}-data`),
        STATE_API: bucket.url.origin,
        STATE_BUCKET: "bucket",
        STATE_OBJECT: `${work}/state.tar.gz`,
        STATE_ACCESS_TOKEN: "test",
        WORK: join(root, work),
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  )
  running.push(proc)
  return new Response(proc.stdout).text()
}
const start = `await State.restore(process.env.WORK); await State.claim();`

test("the next instance gets what was written after its own start", async () => {
  await instance("seed", "deploy", `${start} await Bun.write(file, "first"); await State.finish("test")`)
  const old = instance(
    "old",
    "deploy",
    `${start} State.onHandover(async () => { await Bun.write(file, "last words"); await State.finish("handover"); console.log("left"); process.exit(0) }, 50)
     setInterval(() => {}, 1000)`,
  )
  while (!objects.has("deploy/owner.json")) await Bun.sleep(20)
  const next = await instance(
    "next",
    "deploy",
    `console.log("taken", await State.taken()); await State.takeOver(); await Bun.write(file, "stale"); ${start} console.log(await read())`,
  )
  expect(await old).toContain("left")
  expect(next).toContain("taken true")
  expect(next).toContain("last words")
  expect(objects.has("deploy/handover.json")).toBe(false)
})

test("the last snapshot follows one already on its way", async () => {
  uploadDelay = 400
  await instance(
    "one",
    "overlap",
    `${start} await Bun.write(file, "before"); void State.backup("interval"); await Bun.sleep(250); await Bun.write(file, "after it began"); await State.finish("shutdown")`,
  )
  uploadDelay = 0
  expect(await instance("two", "overlap", `await Bun.write(file, ""); ${start} console.log(await read())`)).toContain("after it began")
})

test("an owner that does not answer is replaced, and can no longer overwrite", async () => {
  const lost = instance(
    "lost",
    "crash",
    `${start} await Bun.write(file, "old"); await State.backup("one")
     while (!(await fetch(process.env.STATE_API + "/storage/v1/b/bucket/o/crash%2Fgo").then((r) => r.ok))) await Bun.sleep(30)
     await Bun.write(file, "from the grave"); await State.backup("two"); await State.finish("three")`,
  )
  while (!objects.has("crash/state.tar.gz")) await Bun.sleep(20)
  await instance(
    "next",
    "crash",
    `await State.takeOver({ answer: 100, leave: 100 }); ${start} await Bun.write(file, "new"); await State.backup("one")`,
  )
  const kept = objects.get("crash/state.tar.gz")!.generation
  objects.set("crash/go", { body: new ArrayBuffer(0), generation: 1 })
  await lost
  expect(objects.get("crash/state.tar.gz")!.generation).toBe(kept)
  expect(objects.has("crash/owner.json")).toBe(true)
})

test("a bucket that fails for a moment costs neither the saved state nor the last snapshot", async () => {
  await instance("one", "flaky", `${start} await Bun.write(file, "kept"); await State.finish("test")`)
  broken.set("GET flaky/state.tar.gz", 2).set("POST flaky/state.tar.gz", 1)
  const two = await instance(
    "two",
    "flaky",
    `await Bun.write(file, ""); await State.restore(process.env.WORK, [10, 10]); await State.claim()
     console.log(await read(), State.saving()); await Bun.write(file, "last"); await State.finish("test")`,
  )
  expect(two).toContain("kept true")
  expect(await instance("three", "flaky", `await Bun.write(file, ""); ${start} console.log(await read())`)).toContain("last")
  broken.set("GET flaky/state.tar.gz", 9)
  expect(await instance("four", "flaky", `await State.restore(process.env.WORK, [10]); console.log(State.saving())`)).toContain("false")
})

test("a failed look at the owner is no handover", async () => {
  objects.set("wait/owner.json", { body: new TextEncoder().encode('{"id":"other"}').buffer, generation: 1 })
  broken.set("GET wait/owner.json", 2)
  const waited = await instance(
    "next",
    "wait",
    `const from = Date.now(); await State.takeOver({ answer: 1500, leave: 1500 }); console.log(Date.now() - from > 1400)`,
  )
  expect(waited).toContain("true")
})

test("files written while they are packed do not spoil the archive, other errors do", () => {
  expect(onlyChanged(1, "tar: workspace/log: file changed as we read it\n")).toBe(true)
  expect(onlyChanged(1, "tar: a: file changed as we read it\ntar: b: Cannot open: Permission denied")).toBe(false)
  expect(onlyChanged(1, "")).toBe(false)
  expect(onlyChanged(2, "tar: a: file changed as we read it")).toBe(false)
})
