/**
 * The cells: a gateway of agent-web with an opencode of its own for each person, with a folder nobody else's can read.
 *
 * This one runs them as processes on a Mac, each in a sandbox of the system's kernel, to develop and test the hub with. On
 * Cloud Run a cell is a service, whose container keeps it apart (run-cells.ts).
 */
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Members } from "./members"

export type Cells = {
  /** Where the cell answers, once it does. What was known before `since` no longer counts. */
  ready(id: string, since?: number): URL | undefined
  start(id: string): Promise<URL>
  /** Has it save its state and waits until it is gone. It does not start again before `then` is done. */
  stop(id: string, then?: () => Promise<void> | void): Promise<void>
  /** Deletes what a stopped cell left where it ran. */
  clear(id: string): Promise<void> | void
  running(): Promise<Status[]>
  /** What a request to a cell needs besides, to be let through. */
  pass?(url: URL): Promise<Record<string, string>>
}

/** `memory` in bytes, of all its programs, where that is known. */
export type Status = { id: string; since: number; memory?: number }

type Running = { proc: Bun.Subprocess; ready: URL; since: number }

function freePort() {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const { port } = probe
  void probe.stop(true)
  return port!
}

/** Services of the system a cell needs, for names, certificates and user ids. Others could start a program outside. */
const SERVICES = [
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.system.notification_center",
  "com.apple.system.logger",
  "com.apple.logd",
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  "com.apple.dnssd.service",
  "com.apple.SystemConfiguration.configd",
  "com.apple.SystemConfiguration.DNSConfiguration",
]

/** Everything of this person's home, the hub and the other cells is out of reach. The last rule that fits counts. */
export const profile = (hidden: string[], runtime: string, own: string) => {
  const above = (path: string): string[] => (path === "/" ? [] : [path, ...above(dirname(path))])
  const quote = (path: string) => JSON.stringify(path)
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    '(allow file-write* (subpath "/dev"))',
    `(deny file-read* file-write* ${hidden.map((path) => `(subpath ${quote(path)})`).join(" ")})`,
    `(allow file-read-metadata ${[...new Set([...above(runtime), ...above(own)])].map((path) => `(literal ${quote(path)})`).join(" ")})`,
    `(allow file-read* (subpath ${quote(runtime)}))`,
    `(allow file-read* file-write* (subpath ${quote(own)}))`,
    "(deny mach-lookup)",
    `(allow mach-lookup ${SERVICES.map((name) => `(global-name ${quote(name)})`).join(" ")})`,
    "(deny mach-register)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    "(deny job-creation)",
    "(deny mach-priv*)",
    "(deny mach-task*)",
    "(deny ipc-posix-shm*)",
    // The environment of another process, and with it the key of its cell.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny process-info*)",
    "(allow process-info* (target same-sandbox))",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
  ].join("\n")
}

export function localCells(options: {
  /** Holds a folder for each cell. */
  root: string
  /** gateway.js, plugin/, dist/ and bin/opencode, as in the image of agent-web. */
  runtime: string
  members: Members
  /** Checks who calls. */
  open: string
  /** The same for all (models.ts). */
  env: Record<string, string>
}): Cells & { close(): Promise<void> } {
  if (process.platform !== "darwin") throw new Error("local cells need the sandbox of macOS")
  mkdirSync(options.root, { recursive: true, mode: 0o700 })
  const root = realpathSync(options.root)
  const runtime = realpathSync(options.runtime)
  const running = new Map<string, Running>()

  async function launch(id: string): Promise<Running> {
    const own = join(root, id)
    for (const name of ["home", "workspace", "tmp"]) mkdirSync(join(own, name), { recursive: true, mode: 0o700 })
    const rules = join(root, `${id}.sb`)
    writeFileSync(
      rules,
      profile(
        ["/Users", "/Volumes", "/private/tmp", "/private/var/tmp", "/private/var/folders", dirname(root)],
        runtime,
        own,
      ),
    )
    const [port, inner] = [freePort(), freePort()]
    const key = await options.members.key(id)
    const home = join(own, "home")
    const proc = Bun.spawn(["/usr/bin/sandbox-exec", "-f", rules, process.execPath, join(runtime, "gateway.js")], {
      cwd: join(own, "workspace"),
      env: {
        PATH: process.env.PATH,
        LANG: "en_US.UTF-8",
        ...options.env,
        HOME: home,
        TMPDIR: join(own, "tmp"),
        // zsh keeps the text of a here-document there, whatever TMPDIR says.
        TMPPREFIX: join(own, "tmp", "zsh"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_CACHE_HOME: join(home, "cache"),
        PORT: String(port),
        HOST: "127.0.0.1",
        OPENCODE_PORT: String(inner),
        OPENCODE_BIN: join(runtime, "bin", "opencode"),
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        STATIC_DIR: join(runtime, "dist"),
        PLUGIN_DIR: join(runtime, "plugin"),
        WORKSPACE_DIR: join(own, "workspace"),
        CELL_ID: id,
        HUB_PUBLIC_KEY: options.open,
        STATE_BUCKET: id,
        STATE_ACCESS_TOKEN: key,
      },
      stdout: Bun.file(join(root, `${id}.log`)),
      stderr: Bun.file(join(root, `${id}.err`)),
    })
    const url = new URL(`http://127.0.0.1:${port}`)
    for (let i = 0; i < 240 && proc.exitCode === null; i++) {
      const res = await fetch(new URL("/healthz", url)).catch(() => undefined)
      if (res?.ok) return { proc, ready: url, since: Date.now() }
      await Bun.sleep(250)
    }
    proc.kill()
    throw new Error(`cell ${id} did not start; see ${join(root, `${id}.err`)}`)
  }

  const starting = new Map<string, Promise<URL>>()
  const stopping = new Map<string, Promise<void>>()
  if (!existsSync(join(runtime, "gateway.js"))) throw new Error(`no gateway.js in ${runtime}; run ./run.sh runtime`)

  const cells: Cells = {
    ready: (id) => (stopping.has(id) ? undefined : running.get(id)?.ready),
    start(id) {
      const known = starting.get(id)
      if (known) return known
      const url = (async () => {
        while (stopping.has(id)) await stopping.get(id)!.catch(() => {})
        const ready = running.get(id)?.ready
        if (ready) return ready
        // Bun crashes now and then while opencode starts.
        const entry = await launch(id).catch((err: Error) => {
          console.error(`${err.message}; trying once more`)
          return launch(id)
        })
        running.set(id, entry)
        void entry.proc.exited.then(() => running.get(id) === entry && running.delete(id))
        return entry.ready
      })().finally(() => starting.delete(id))
      starting.set(id, url)
      return url
    },
    stop(id, then) {
      const [before, start] = [stopping.get(id), starting.get(id)]
      const done = (async () => {
        await before?.catch(() => {})
        // A start that waits for a stop would wait for this one.
        if (!before) await start?.catch(() => {})
        const entry = running.get(id)
        if (entry) {
          entry.proc.kill("SIGTERM")
          const timer = setTimeout(() => entry.proc.kill("SIGKILL"), 12_000)
          await entry.proc.exited
          clearTimeout(timer)
          running.delete(id)
        }
        await then?.()
      })().finally(() => stopping.get(id) === done && stopping.delete(id))
      stopping.set(id, done)
      return done
    },
    clear: (id) => rmSync(join(root, id), { recursive: true, force: true }),
    async running() {
      const list = await new Response(Bun.spawn(["ps", "-axo", "pid=,ppid=,rss="], { stderr: "ignore" }).stdout).text()
      const procs = list
        .trim()
        .split("\n")
        .map((line) => line.trim().split(/\s+/).map(Number))
      const size = (pid: number): number =>
        procs.reduce((all, [id, parent, rss]) => all + (id === pid ? rss! * 1024 : parent === pid ? size(id!) : 0), 0)
      return [...running].map(([id, entry]) => ({ id, since: entry.since, memory: size(entry.proc.pid) }))
    },
  }
  return {
    ...cells,
    close: async () => void (await Promise.all([...running.keys(), ...starting.keys()].map((id) => cells.stop(id)))),
  }
}
