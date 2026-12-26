/**
 * Who may use the app, and the cell of each. Collections:
 *
 *   members   by a hash of the email
 *   cells     by id, with a hash of the key with which the cell shows who it is
 *
 * A cell keeps its id when its key changes. One that is closed gets nothing any more, whatever key it has.
 */
import type { Store } from "@opencode/agent-connect/store"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

export type Role = "admin" | "member"
export type Member = {
  email: string
  role: Role
  active: boolean
  cell: string
  created: number
  seen?: number
  /** Since when they may not use it any more. */
  left?: number
  /** Their own, in place of everybody's. */
  limits?: { day?: number; month?: number }
}
type Cell = { owner: string; key?: string; closed: boolean }

/** Shown to the user as it is. */
export class Refused extends Error {}

const MOST = 1000
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const idOf = (email: string) => hash(email.toLowerCase())

export type Members = ReturnType<typeof createMembers>

export function createMembers(store: Store) {
  const find = async (email: string) => (await store.get<Member>("members", idOf(email)))?.data
  const list = async () =>
    (await store.list<Member>("members", MOST)).map((item) => item.data).sort((a, b) => a.email.localeCompare(b.email))
  const save = (member: Member) => store.put("members", idOf(member.email), member)

  // One change at a time, so that two admins cannot take the role from each other at once.
  let queue: Promise<unknown> = Promise.resolve()
  const alone = <T>(run: () => Promise<T>) => {
    const next = queue.then(run, run)
    queue = next.catch(() => {})
    return next
  }

  async function create(email: string, role: Role) {
    const cell = `c${randomBytes(8).toString("hex")}`
    await store.put("cells", cell, { owner: email, closed: false } satisfies Cell)
    await save({ email, role, active: true, cell, created: Date.now() })
  }

  return {
    find,
    list,
    /** Adds the addresses in a text, however they are separated. Answers with the new ones. */
    add: (text: string, role: Role = "member") =>
      alone(async () => {
        const emails = [
          ...new Set(
            text
              .toLowerCase()
              .split(/[\s,;]+/)
              .filter(Boolean),
          ),
        ]
        const wrong = emails.filter((email) => !EMAIL.test(email))
        if (!emails.length || wrong.length)
          throw new Refused(`이메일 주소를 확인해 주세요. ${wrong.slice(0, 5).join(", ")}`)
        const known = new Set((await list()).map((member) => member.email))
        const fresh = emails.filter((email) => !known.has(email))
        if (known.size + fresh.length > MOST) throw new Refused(`구성원은 ${MOST}명까지 추가할 수 있어요.`)
        for (const email of fresh) await create(email, role)
        return fresh
      }),
    change: (email: string, change: Partial<Pick<Member, "role" | "active" | "left" | "limits">>) =>
      alone(async () => {
        const member = await find(email)
        if (!member) throw new Refused("없는 구성원이에요.")
        const next = { ...member, ...change }
        const admins = (await list()).filter(
          (item) => item.role === "admin" && item.active && item.email !== member.email,
        )
        const [was, stays] = [member, next].map((item) => item.role === "admin" && item.active)
        if (was && !stays && !admins.length) throw new Refused("관리자는 한 명 이상 있어야 해요.")
        await save(next)
        return next
      }),
    byCell: async (cell: string) => {
      const owner = (await store.get<Cell>("cells", cell))?.data.owner
      return owner === undefined ? undefined : find(owner)
    },
    /** Takes someone who may not use it off the list. Should they come back, they start with a new cell. */
    remove: (email: string) =>
      alone(async () => {
        const member = await find(email)
        if (!member || member.active) throw new Refused("사용을 중지한 구성원만 제거할 수 있어요.")
        await store.remove("cells", member.cell)
        await store.remove("members", idOf(email))
      }),
    /** The people named in the settings are admins at every start, so that nobody is locked out for good. */
    recover: (emails: string[]) =>
      alone(async () => {
        for (const email of emails) {
          const member = await find(email)
          if (!member) await create(email.toLowerCase(), "admin")
          else if (member.role !== "admin" || !member.active)
            await save({ ...member, role: "admin", active: true, left: undefined })
          if (member)
            await store.put("cells", member.cell, {
              ...(await store.get<Cell>("cells", member.cell))!.data,
              closed: false,
            })
        }
      }),
    saw: async (member: Member) => {
      if (Date.now() - (member.seen ?? 0) < 60 * 60_000) return
      await alone(async () => {
        const now = await find(member.email)
        if (now) await save({ ...now, seen: Date.now() })
      })
    },
    /** A new key for a cell about to start. The one before stops working. */
    async key(cell: string) {
      const found = await store.get<Cell>("cells", cell)
      if (!found || found.data.closed) throw new Error("this cell is closed")
      const secret = randomBytes(32).toString("base64url")
      await store.put("cells", cell, { ...found.data, key: hash(secret) })
      return `${cell}.${secret}`
    },
    async close(cell: string, closed: boolean) {
      const found = await store.get<Cell>("cells", cell)
      if (found) await store.put("cells", cell, { ...found.data, closed })
    },
    /** The cell a key belongs to. */
    async holder(key: string) {
      const [id = "", secret = ""] = key.split(".")
      if (!/^c[a-f0-9]{16}$/.test(id) || !secret) return undefined
      const cell = (await store.get<Cell>("cells", id))?.data
      if (!cell?.key || cell.closed) return undefined
      return timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(cell.key)) ? { id, owner: cell.owner } : undefined
    },
  }
}
