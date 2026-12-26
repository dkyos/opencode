/**
 * The saved state of the cells, a folder for each. Every write gets a new generation and may name the one it replaces,
 * as in Cloud Storage. The last few of each object are kept.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const KEEP = 10

export function createObjects(root: string) {
  let last = 0
  const folder = (cell: string, name: string) => join(root, cell, encodeURIComponent(name))
  const current = (dir: string) => (existsSync(join(dir, "current")) ? readFileSync(join(dir, "current"), "utf8") : "0")
  return {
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
        last = Math.max(last + 1, Date.now() * 1000)
        renameSync(part, join(dir, String(last)))
        writeFileSync(join(dir, "current.new"), String(last))
        renameSync(join(dir, "current.new"), join(dir, "current"))
        const old = readdirSync(dir)
          .filter((item) => /^\d+$/.test(item))
          .sort()
          .slice(0, -KEEP)
        for (const item of old) rmSync(join(dir, item))
        return String(last)
      } finally {
        rmSync(part, { force: true })
      }
    },
    /** Older generations stay. */
    remove: (cell: string, name: string) => rmSync(join(folder(cell, name), "current"), { force: true }),
  }
}
export type Objects = ReturnType<typeof createObjects>
