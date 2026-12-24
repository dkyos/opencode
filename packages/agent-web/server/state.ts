/**
 * Keeps the agent's state across Cloud Run instances, which start with an empty disk.
 *
 * The workspace and opencode's data directory (sessions database, revert snapshots, files) are packed into one
 * tar.gz object in STATE_BUCKET. The gateway restores it before opencode starts, uploads a new snapshot when
 * something changed (checked every BACKUP_INTERVAL seconds), and once more on shutdown. SQLite databases are
 * copied with VACUUM INTO so the archive never holds a half-written page. The bucket keeps old versions, so a bad
 * snapshot can be rolled back by restoring an earlier generation of the object.
 *
 * Without STATE_BUCKET every function here is a no-op.
 */
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

const BUCKET = process.env.STATE_BUCKET ?? ""
const OBJECT = process.env.STATE_OBJECT ?? "agent/state.tar.gz"
const INTERVAL = Math.max(30, Number(process.env.BACKUP_INTERVAL ?? 60)) * 1000

// Regenerable or bulky content that is not worth carrying between instances: these names anywhere, plus opencode's
// logs and cloned reference repositories in its data directory.
const SKIP_DIRS = new Set(["node_modules", ".venv", "__pycache__"])
const SKIP_DATA_DIRS = ["log", "repos"]
const LIVE_DB = /\.db(-wal|-shm|-journal)?$/

export const enabled = BUCKET !== ""

type Roots = { workspace: string; data: string }

/** opencode's data directory. */
export const dataDir = () =>
  resolve(process.env.XDG_DATA_HOME ?? join(process.env.HOME ?? "/tmp", ".local", "share"), "opencode")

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

async function download(object: string, target: string, signal?: AbortSignal): Promise<boolean> {
  const url = `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o/${encodeURIComponent(object)}?alt=media`
  const res = await fetch(url, { headers: { authorization: `Bearer ${await token()}` }, signal })
  if (res.status === 404) return false
  if (!res.ok) throw new Error(`download gs://${BUCKET}/${object}: HTTP ${res.status} ${await res.text()}`)
  await Bun.write(target, res)
  return true
}

async function upload(source: string) {
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(OBJECT)}`
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/gzip" },
    body: Bun.file(source),
  })
  if (!res.ok) throw new Error(`upload gs://${BUCKET}/${OBJECT}: HTTP ${res.status} ${await res.text()}`)
}

// ── archive ─────────────────────────────────────────────────────────────────
async function tar(args: string[]) {
  const proc = Bun.spawn(["tar", ...args], { stdout: "ignore", stderr: "pipe" })
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
  if (code !== 0) throw new Error(`tar ${args[0]}: ${err.trim()}`)
}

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
let running: Promise<void> | undefined
// Set only after a restore succeeded (or found nothing): an instance that could not read the saved state must not
// overwrite it with an empty one.
let safe = false

export async function restore(workspace: string) {
  paths = roots(workspace)
  if (!enabled) return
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
  } catch (err) {
    console.error(`STATE RESTORE FAILED, backups disabled for this instance: ${err instanceof Error ? err.message : err}`)
  }
}

/**
 * Fetches domain data (domains/<file> in the bucket, uploaded by `run.sh data`) into `target`. A file that is missing
 * or fails only costs its domain, never the start. `target` must be outside the backed-up folders.
 */
export async function fetchDomains(files: string[], target: string) {
  if (!enabled) return
  mkdirSync(target, { recursive: true })
  await Promise.all(
    files.map(async (file) => {
      const part = join(target, `${file}.part`)
      try {
        if (!(await download(`domains/${file}`, part, AbortSignal.timeout(30_000))))
          return console.error(`domain data gs://${BUCKET}/domains/${file} not found`)
        renameSync(part, join(target, file))
        console.log(`domain data ${file}: ${(statSync(join(target, file)).size / 1e6).toFixed(1)} MB`)
      } catch (err) {
        console.error(`domain data ${file} failed: ${err instanceof Error ? err.message : err}`)
      }
    }),
  )
}

export function backup(reason: string): Promise<void> {
  if (!enabled || !safe || !paths) return Promise.resolve()
  if (running) return running
  const roots = paths
  running = (async () => {
    const now = fingerprint(roots)
    if (now === last) return
    const archive = join(tmpdir(), "agent-state-backup.tar.gz")
    const started = Date.now()
    try {
      await snapshot(roots, archive)
      await upload(archive)
      last = now
      console.log(`state saved (${reason}, ${(statSync(archive).size / 1e6).toFixed(1)} MB, ${Date.now() - started}ms)`)
    } catch (err) {
      console.error(`state backup failed (${reason}): ${err instanceof Error ? err.message : err}`)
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
