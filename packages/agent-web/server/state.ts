/**
 * Keeps the agent's state across Cloud Run instances, which start with an empty disk.
 *
 * The workspace and opencode's data directory (sessions database, revert snapshots, files) are packed into one
 * tar.gz object in STATE_BUCKET. The gateway restores it before opencode starts, uploads a new snapshot when
 * something changed (checked every BACKUP_INTERVAL seconds), and once more on shutdown. SQLite databases are
 * copied with VACUUM INTO so the archive never holds a half-written page. The bucket keeps old versions, so a bad
 * snapshot can be rolled back by restoring an earlier generation of the object.
 *
 * During a deploy two instances run at once. Only the owner (OWNER object) works on the state; the next one asks it to
 * leave (HANDOVER object), waits for its last snapshot and restores that. Uploads name the generation they replace, so
 * an instance that lost its ownership cannot overwrite its successor.
 *
 * Without STATE_BUCKET every function here is a no-op.
 */
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"

const BUCKET = process.env.STATE_BUCKET ?? ""
const OBJECT = process.env.STATE_OBJECT ?? "agent/state.tar.gz"
const OWNER = join(dirname(OBJECT), "owner.json")
const HANDOVER = join(dirname(OBJECT), "handover.json")
const API = process.env.STATE_API ?? "https://storage.googleapis.com"
const INTERVAL = Math.max(30, Number(process.env.BACKUP_INTERVAL ?? 60)) * 1000

// Regenerable or bulky content that is not worth carrying between instances: these names anywhere, plus opencode's
// logs and cloned reference repositories in its data directory.
const SKIP_DIRS = new Set(["node_modules", ".venv", "__pycache__"])
const SKIP_DATA_DIRS = ["log", "repos"]
const LIVE_DB = /\.db(-wal|-shm|-journal)?$/

export const enabled = BUCKET !== ""

type Roots = { workspace: string; data: string }

/** opencode's data directory; the `agent` CLI has its own (OPENCODE_APP_NAME, packages/util/src/global.ts). */
export const dataDir = () =>
  resolve(process.env.XDG_DATA_HOME ?? join(process.env.HOME ?? "/tmp", ".local", "share"), process.env.OPENCODE_APP_NAME || "opencode")

const roots = (workspace: string): Roots => ({ workspace: resolve(workspace), data: dataDir() })

// ── GCS JSON API ────────────────────────────────────────────────────────────
async function token(): Promise<string> {
  // Local runs can pass a token (gcloud auth print-access-token); on Cloud Run the metadata server issues one.
  if (process.env.STATE_ACCESS_TOKEN) return process.env.STATE_ACCESS_TOKEN
  const res = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "metadata-flavor": "Google" } },
  )
  if (!res.ok) throw new Error(`metadata token: HTTP ${res.status}`)
  return ((await res.json()) as { access_token: string }).access_token
}

const objectUrl = (object: string) => `${API}/storage/v1/b/${BUCKET}/o/${encodeURIComponent(object)}`

/** The saved state this instance last read or wrote; "0" when there was none. */
let generation = "0"

async function download(object: string, target: string): Promise<boolean> {
  const url = `${objectUrl(object)}?alt=media`
  const res = await fetch(url, { headers: { authorization: `Bearer ${await token()}` } })
  if (res.status === 404) return false
  if (!res.ok) throw new Error(`download gs://${BUCKET}/${object}: HTTP ${res.status} ${await res.text()}`)
  await Bun.write(target, res)
  if (object === OBJECT) generation = res.headers.get("x-goog-generation") ?? generation
  return true
}

/** Behind the hub: asks it where to send the data, which may be more than a request to a Cloud Run service can hold. */
async function send(source: string, query: string) {
  const type = { "content-type": "application/gzip" }
  const key = { authorization: `Bearer ${await token()}` }
  const url = `${API}/upload/storage/v1/b/${BUCKET}/o?uploadType=resumable&name=${encodeURIComponent(OBJECT)}${query}`
  const size = { "x-upload-content-type": type["content-type"], "x-upload-content-length": String(statSync(source).size) }
  const res = await fetch(url, { method: "POST", headers: { ...key, ...size } })
  const to = res.headers.get("location")
  if (!res.ok || !to) return res
  // The address is all it takes elsewhere; the key is for the hub only.
  const same = new URL(to).origin === new URL(API).origin
  return fetch(to, { method: "PUT", headers: { ...type, ...(same ? key : {}) }, body: Bun.file(source) })
}

const put = async (object: string, type: string, body: BodyInit, query = "") =>
  fetch(`${API}/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(object)}${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await token()}`, "content-type": type },
    body,
  })

async function readJson(object: string) {
  const res = await fetch(`${objectUrl(object)}?alt=media`, {
    headers: { authorization: `Bearer ${await token()}`, "cache-control": "no-store" },
  })
  if (res.status === 404) return
  if (!res.ok) throw new Error(`read gs://${BUCKET}/${object}: HTTP ${res.status}`)
  return (await res.json()) as { id: string; leaving?: boolean }
}

async function writeJson(object: string, value: { id: string; leaving?: boolean }) {
  const res = await put(object, "application/json", JSON.stringify(value))
  if (!res.ok) throw new Error(`write gs://${BUCKET}/${object}: HTTP ${res.status}`)
}

const remove = async (object: string) =>
  void (await fetch(objectUrl(object), { method: "DELETE", headers: { authorization: `Bearer ${await token()}` } }))

async function upload(source: string) {
  const query = `&ifGenerationMatch=${generation}`
  const res = await (process.env.CELL_ID ? send(source, query) : put(OBJECT, "application/gzip", Bun.file(source), query))
  if (res.status === 412) {
    if ((await readJson(OWNER))?.id !== me) {
      safe = false
      throw new Error("another instance owns the state now; this one saves no more")
    }
    // Written by an instance that had stopped answering. This one holds what the user sees; the bucket keeps the other.
    const found = await fetch(objectUrl(OBJECT), { headers: { authorization: `Bearer ${await token()}` } })
    generation = found.ok ? ((await found.json()) as { generation: string }).generation : "0"
    console.error(`state gs://${BUCKET}/${OBJECT} was replaced; its version ${generation} is kept in the bucket`)
    return upload(source)
  }
  if (!res.ok) throw new Error(`upload gs://${BUCKET}/${OBJECT}: HTTP ${res.status} ${await res.text()}`)
  generation = ((await res.json()) as { generation: string }).generation
}

// ── ownership ───────────────────────────────────────────────────────────────
const me = `${process.env.K_REVISION ?? "local"}-${crypto.randomUUID()}`

/** Whether another instance works on the state, or stopped without saying so. */
export async function taken() {
  if (!enabled) return false
  return Boolean(await readJson(OWNER).catch((err) => void console.error(String(err))))
}

export async function claim() {
  if (!enabled || !safe) return
  await writeJson(OWNER, { id: me })
  await remove(HANDOVER)
}

/** Asks the owner to leave and waits until its last snapshot is saved. One that does not answer is taken for dead. */
export async function takeOver(patience = { answer: 8_000, leave: 25_000 }) {
  const started = Date.now()
  let asked = false
  let leaving = false
  for (;;) {
    // One failed request says nothing about the owner: going on now would restore a state it is still writing.
    try {
      if (!asked) await writeJson(HANDOVER, { id: me })
      asked = true
      const owner = await readJson(OWNER)
      if (!owner) return console.log(`state handed over in ${Date.now() - started}ms`)
      leaving = Boolean(owner.leaving)
    } catch (err) {
      console.error(String(err))
    }
    if (Date.now() - started > (leaving ? patience.leave : patience.answer))
      return console.error("the state owner did not hand over; taking its last snapshot")
    await Bun.sleep(400)
  }
}

/** Calls `leave` once when another instance asks for the state. */
export function onHandover(leave: () => void, every = 2_500) {
  if (!enabled) return
  const timer = setInterval(async () => {
    const asked = await readJson(HANDOVER).catch(() => undefined)
    if (!asked || asked.id === me) return
    clearInterval(timer)
    await writeJson(OWNER, { id: me, leaving: true }).catch((err) => console.error(String(err)))
    leave()
  }, every)
  timer.unref()
}

/** The last snapshot, for when opencode has stopped. One already running began before that, so it is not enough. */
export async function finish(reason: string) {
  await running
  if (!(await backup(reason))) await backup(`${reason}, again`)
  if (!enabled || (await readJson(OWNER).catch(() => undefined))?.id !== me) return
  await remove(OWNER)
}

// ── archive ─────────────────────────────────────────────────────────────────
async function tar(args: string[]) {
  const proc = Bun.spawn(["tar", ...args], { stdout: "ignore", stderr: "pipe", env: { ...process.env, LC_ALL: "C" } })
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
  if (code !== 0 && !onlyChanged(code, err)) throw new Error(`tar ${args[0]}: ${err.trim()}`)
}

/** GNU tar's exit code 1 for files written while it read them, such as logs: the archive is whole, so it is kept. */
export const onlyChanged = (code: number, err: string) =>
  code === 1 &&
  err
    .trim()
    .split("\n")
    .every((line) => /: (file changed as we read it|File removed before we read it|File shrank by \d+ bytes; padding with zeros)$/.test(line))

/** Paths relative to "/" so the archive restores to the same absolute locations. */
const rel = (path: string) => relative("/", path)

function fingerprint({ workspace, data }: Roots): string {
  let count = 0
  let size = 0
  let newest = 0
  const skipped = new Set(SKIP_DATA_DIRS.map((name) => join(data, name)))
  const walk = (dir: string) => {
    if (skipped.has(dir)) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      try {
        const info = statSync(join(dir, entry.name))
        count++
        size += info.size
        newest = Math.max(newest, info.mtimeMs)
      } catch {
        // Removed while walking.
      }
    }
  }
  walk(workspace)
  walk(data)
  return `${count}:${size}:${newest}`
}

async function snapshot({ workspace, data }: Roots, out: string) {
  const stage = join(tmpdir(), `agent-state-${process.pid}`)
  rmSync(stage, { recursive: true, force: true })
  // Consistent copies of every database, staged at their real path below the stage root.
  const databases = existsSync(data) ? readdirSync(data).filter((name) => name.endsWith(".db")) : []
  for (const name of databases) {
    const copy = join(stage, rel(data), name)
    mkdirSync(join(stage, rel(data)), { recursive: true })
    const db = new Database(join(data, name))
    try {
      db.run("VACUUM INTO ?", [copy])
    } finally {
      db.close()
    }
  }
  const excludes = [
    ...[...SKIP_DIRS].flatMap((name) => ["--exclude", name]),
    ...SKIP_DATA_DIRS.flatMap((name) => ["--exclude", `${rel(data)}/${name}`]),
  ]
  const live = existsSync(data) ? readdirSync(data).filter((name) => LIVE_DB.test(name)) : []
  const liveExcludes = live.flatMap((name) => ["--exclude", `${rel(data)}/${name}`])
  const sources = [workspace, data].filter(existsSync).map(rel)
  // The database copies are appended in a second pass: the exclude patterns that drop the live files would also
  // match the copies, which sit at the same relative path.
  const plain = out.replace(/\.gz$/, "")
  rmSync(plain, { force: true })
  await tar(["-cf", plain, ...excludes, ...liveExcludes, "-C", "/", ...sources])
  if (databases.length) await tar(["-rf", plain, "-C", stage, ...databases.map((name) => `${rel(data)}/${name}`)])
  const gzip = Bun.spawn(["gzip", "-f", plain], { stdout: "ignore", stderr: "pipe" })
  if ((await gzip.exited) !== 0) throw new Error(`gzip: ${(await new Response(gzip.stderr).text()).trim()}`)
  rmSync(stage, { recursive: true, force: true })
}

// ── lifecycle ───────────────────────────────────────────────────────────────
let paths: Roots | undefined
let last = ""
let running: Promise<boolean> | undefined
// Set only after a restore succeeded (or found nothing): an instance that could not read the saved state must not
// overwrite it with an empty one.
let safe = false

/** Whether what happens here outlives this instance; the app warns the user when it does not. */
export const saving = () => !enabled || safe

export async function restore(workspace: string, pauses = [500, 1_500, 4_000]) {
  paths = roots(workspace)
  if (!enabled) return
  for (const pause of [...pauses, undefined]) {
    if (await tryRestore(paths)) return
    if (pause !== undefined) await Bun.sleep(pause)
  }
  console.error("STATE RESTORE FAILED, backups disabled for this instance")
}

async function tryRestore(paths: Roots) {
  const archive = join(tmpdir(), "agent-state-restore.tar.gz")
  const started = Date.now()
  try {
    if (await download(OBJECT, archive)) {
      // Drop stale databases first: their WAL files would not match the restored copies.
      if (existsSync(paths.data))
        for (const name of readdirSync(paths.data)) if (LIVE_DB.test(name)) rmSync(join(paths.data, name))
      await tar(["-xzf", archive, "-C", "/"])
      rmSync(archive, { force: true })
      console.log(`state restored from gs://${BUCKET}/${OBJECT} in ${Date.now() - started}ms`)
    } else console.log(`no saved state at gs://${BUCKET}/${OBJECT}; starting fresh`)
    safe = true
    last = fingerprint(paths)
    return true
  } catch (err) {
    console.error(`state restore failed: ${err instanceof Error ? err.message : err}`)
    return false
  }
}

/** False when there was something to save and that failed. */
export function backup(reason: string): Promise<boolean> {
  if (!enabled || !safe || !paths) return Promise.resolve(true)
  if (running) return running
  const roots = paths
  running = (async () => {
    const now = fingerprint(roots)
    if (now === last) return true
    const archive = join(tmpdir(), "agent-state-backup.tar.gz")
    const started = Date.now()
    try {
      await snapshot(roots, archive)
      await upload(archive)
      last = now
      console.log(`state saved (${reason}, ${(statSync(archive).size / 1e6).toFixed(1)} MB, ${Date.now() - started}ms)`)
      return true
    } catch (err) {
      console.error(`state backup failed (${reason}): ${err instanceof Error ? err.message : err}`)
      return false
    } finally {
      rmSync(archive, { force: true })
    }
  })().finally(() => (running = undefined))
  return running
}

export function schedule() {
  if (!enabled) return
  setInterval(() => void backup("interval"), INTERVAL).unref()
}
