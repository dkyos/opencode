/**
 * The saved state of the cells, a folder for each. Every write gets a new generation and may name the one it replaces,
 * as in Cloud Storage. Older ones are kept: the last few, and the last of each day for two weeks.
 */
import { randomBytes } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  cpSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const KEEP = 5
const DAYS = 14
const DAY = 24 * 60 * 60_000
export type Version = { generation: string; at: number; size: number; current: boolean }

export type Objects = {
  /** Newest first. */
  versions(cell: string, name: string): Promise<Version[]>
  /** The versions of all cells that have one. */
  all(name: string): Promise<Map<string, Version[]>>
  /** Makes a copy of an older version the current one. False when it is gone. */
  restore(cell: string, name: string, generation: string): Promise<boolean>
  /** Deletes all of a cell, older versions too. */
  clear(cell: string): Promise<void>
  find(cell: string, name: string): Promise<{ generation: string; body(): Promise<Blob | ReadableStream> } | undefined>
  /** Answers with the new generation, or nothing when `match` is no longer the current one. */
  put(cell: string, name: string, body: Response, match?: string): Promise<string | undefined>
  /** An address that takes the data without a key, once. Null when `match` is no longer the current one, and nothing when
   * the data is to be sent here. */
  begin(cell: string, name: string, size: number, match?: string): Promise<string | null | undefined>
  /** Older generations stay. */
  remove(cell: string, name: string): Promise<void>
}

/** Which of these, newest first, are no longer kept. */
export function outdated(versions: Version[], now = Date.now()) {
  const days = new Set<number>()
  return versions.filter((item, i) => {
    const day = Math.floor((item.at + 9 * 60 * 60_000) / DAY)
    const first = !days.has(day)
    days.add(day)
    return i >= KEEP && !item.current && (!first || now - item.at > DAYS * DAY)
  })
}

export function createObjects(root: string): Objects {
  let last = 0
  const folder = (cell: string, name: string) => join(root, cell, encodeURIComponent(name))
  const current = (dir: string) => (existsSync(join(dir, "current")) ? readFileSync(join(dir, "current"), "utf8") : "0")
  const next = () => (last = Math.max(last + 1, Date.now() * 1000))
  const timeOf = (generation: string) => Math.floor(Number(generation) / 1000)
  const generations = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((item) => /^\d+$/.test(item))
          .sort()
          .reverse()
      : []
  const point = (dir: string, generation: string) => {
    writeFileSync(join(dir, "current.new"), generation)
    renameSync(join(dir, "current.new"), join(dir, "current"))
  }
  const read = (dir: string): Version[] =>
    generations(dir).map((generation) => ({
      generation,
      at: timeOf(generation),
      size: statSync(join(dir, generation)).size,
      current: generation === current(dir),
    }))
  return {
    versions: async (cell, name) => read(folder(cell, name)),
    all: async (name) =>
      new Map(
        (existsSync(root) ? readdirSync(root) : [])
          .map((cell): [string, Version[]] => [cell, read(folder(cell, name))])
          .filter(([, versions]) => versions.length),
      ),
    async restore(cell, name, generation) {
      const dir = folder(cell, name)
      if (!generations(dir).includes(generation)) return false
      const copy = String(next())
      cpSync(join(dir, generation), join(dir, copy))
      point(dir, copy)
      return true
    },
    clear: async (cell) => rmSync(join(root, cell), { recursive: true, force: true }),
    async find(cell, name) {
      const dir = folder(cell, name)
      const generation = current(dir)
      return generation === "0" ? undefined : { generation, body: async () => Bun.file(join(dir, generation)) }
    },
    begin: async () => undefined,
    async put(cell, name, body, match) {
      const dir = folder(cell, name)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const part = join(dir, `part-${randomBytes(6).toString("hex")}`)
      try {
        await Bun.write(part, body)
        // Nothing is awaited from here on: no other write comes in between.
        if (match !== undefined && match !== current(dir)) return undefined
        const generation = String(next())
        renameSync(part, join(dir, generation))
        point(dir, generation)
        for (const item of outdated(read(dir))) rmSync(join(dir, item.generation))
        return generation
      } finally {
        rmSync(part, { force: true })
      }
    },
    remove: async (cell, name) => rmSync(join(folder(cell, name), "current"), { force: true }),
  }
}
