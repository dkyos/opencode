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

export function createObjects(root: string) {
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
  function sweep(dir: string) {
    const days = new Set<number>()
    generations(dir).forEach((item, i) => {
      const day = Math.floor((timeOf(item) + 9 * 60 * 60_000) / DAY)
      const first = !days.has(day)
      days.add(day)
      if (i >= KEEP && item !== current(dir) && (!first || Date.now() - timeOf(item) > DAYS * DAY))
        rmSync(join(dir, item))
    })
  }
  return {
    /** Newest first. */
    versions(cell: string, name: string): Version[] {
      const dir = folder(cell, name)
      return generations(dir).map((generation) => ({
        generation,
        at: timeOf(generation),
        size: statSync(join(dir, generation)).size,
        current: generation === current(dir),
      }))
    },
    /** Makes a copy of an older version the current one. */
    restore(cell: string, name: string, generation: string) {
      const dir = folder(cell, name)
      if (!generations(dir).includes(generation)) return false
      const copy = String(next())
      cpSync(join(dir, generation), join(dir, copy))
      point(dir, copy)
      return true
    },
    /** All of a cell, older versions too. */
    clear: (cell: string) => rmSync(join(root, cell), { recursive: true, force: true }),
    find(cell: string, name: string) {
      const dir = folder(cell, name)
      const generation = current(dir)
      return generation === "0" ? undefined : { generation, file: Bun.file(join(dir, generation)) }
    },
    /** Answers with the new generation, or nothing when `match` is no longer the current one. */
    async put(cell: string, name: string, body: Response, match?: string) {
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
        sweep(dir)
        return generation
      } finally {
        rmSync(part, { force: true })
      }
    },
    /** Older generations stay. */
    remove: (cell: string, name: string) => rmSync(join(folder(cell, name), "current"), { force: true }),
  }
}
export type Objects = ReturnType<typeof createObjects>
