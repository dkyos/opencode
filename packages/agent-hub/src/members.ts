/**
 * Who may use the app, and the cell of each. Collections:
 *
 *   members   by a hash of the email
 *   cells     by id, with a hash of the key with which the cell shows who it is
 *   requests  by a hash of the email: who signed in and is not a member. They have no cell until an admin lets them in
 *
 * A cell keeps its id when its key changes. One that is closed gets nothing any more, whatever key it has.
 *
 * Several processes change these on Cloud Run, so a change names the version it is made to and is made again when that is
 * no longer there. What an admin may do to other admins is checked in one process: there is one instance of their pages.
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
  /** Until when nothing may start their cell or reach it, as it is being stopped. Later, when that was over. */
  halt?: number
}
/** `url` is where the cell answers, on Cloud Run. */
type Cell = { owner: string; key?: string; closed: boolean; url?: string }

export type Request = { email: string; at: number; declined?: boolean }

/** Shown to the user as it is. */
export class Refused extends Error {}

const MOST = 1000
/** Anybody with a Google account can ask. */
const MOST_REQUESTS = 200
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const idOf = (email: string) => hash(email.toLowerCase())

export type Members = ReturnType<typeof createMembers>

export function createMembers(store: Store) {
  const find = async (email: string) => (await store.get<Member>("members", idOf(email)))?.data
  const list = async () =>
    (await store.list<Member>("members", MOST)).map((item) => item.data).sort((a, b) => a.email.localeCompare(b.email))

  async function update<T>(collection: string, id: string, change: (data: T) => T) {
    for (let i = 0; i < 20; i++) {
      const found = await store.get<T>(collection, id)
      if (!found) return undefined
      const next = change(found.data)
      if (await store.put(collection, id, next, { version: found.version })) return next
      await Bun.sleep(Math.random() * 50)
    }
    throw new Error(`the ${collection} record was busy`)
  }
  const edit = (email: string, change: (member: Member) => Member) => update("members", idOf(email), change)
  const editCell = (id: string, change: (cell: Cell) => Cell) => update("cells", id, change)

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
    const member: Member = { email, role, active: true, cell, created: Date.now() }
    // Whoever was faster stays: a second cell would hide the first.
    if (!(await store.put("members", idOf(email), member, { version: null }))) await store.remove("cells", cell)
  }

  const requests = async () =>
    (await store.list<Request>("requests", MOST))
      .map((item) => item.data)
      .filter((item) => !item.declined)
      .sort((a, b) => a.at - b.at)

  return {
    find,
    list,
    /** Those who wait for an admin, the first one first. */
    requests,
    /** Asks for someone who is not a member. `full` says that too many wait already. */
    async ask(email: string): Promise<"new" | "waiting" | "declined" | "full"> {
      const found = (await store.get<Request>("requests", idOf(email)))?.data
      if (found) return found.declined ? "declined" : "waiting"
      if ((await requests()).length >= MOST_REQUESTS) return "full"
      const request: Request = { email: email.toLowerCase(), at: Date.now() }
      return (await store.put("requests", idOf(email), request, { version: null })) ? "new" : "waiting"
    },
    /** An admin's answer. Only to someone who asked, and only once. */
    answer: (email: string, yes: boolean) =>
      alone(async () => {
        const found = (await store.get<Request>("requests", idOf(email)))?.data
        if (!found || found.declined) throw new Refused("이미 처리한 신청이에요.")
        if (!yes) return void (await update<Request>("requests", idOf(email), (now) => ({ ...now, declined: true })))
        if ((await list()).length >= MOST) throw new Refused(`구성원은 ${MOST}명까지 추가할 수 있어요.`)
        await create(found.email, "member")
        await store.remove("requests", idOf(email))
      }),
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
        for (const email of fresh) {
          await create(email, role)
          await store.remove("requests", idOf(email))
        }
        return fresh
      }),
    change: (email: string, change: Partial<Pick<Member, "role" | "active" | "left" | "limits" | "halt">>) =>
      alone(async () => {
        const member = await find(email)
        if (!member) throw new Refused("없는 구성원이에요.")
        const next = { ...member, ...change }
        const admins = (await list()).filter(
          (item) => item.role === "admin" && item.active && item.email !== member.email,
        )
        const [was, stays] = [member, next].map((item) => item.role === "admin" && item.active)
        if (was && !stays && !admins.length) throw new Refused("관리자는 한 명 이상 있어야 해요.")
        return (await edit(member.email, (now) => ({ ...now, ...change })))!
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
            await edit(member.email, (now) => ({ ...now, role: "admin", active: true, left: undefined }))
          if (member) await editCell(member.cell, (cell) => ({ ...cell, closed: false }))
        }
      }),
    saw: async (member: Member) => {
      if (Date.now() - (member.seen ?? 0) < 60 * 60_000) return
      await edit(member.email, (now) => ({ ...now, seen: Date.now() }))
    },
    /** A new key for a cell about to start. The one before stops working. */
    async key(cell: string) {
      const secret = randomBytes(32).toString("base64url")
      const made = await editCell(cell, (now) => {
        if (now.closed) throw new Error("this cell is closed")
        return { ...now, key: hash(secret) }
      })
      if (!made) throw new Error("there is no such cell")
      return `${cell}.${secret}`
    },
    close: async (cell: string, closed: boolean) => void (await editCell(cell, (now) => ({ ...now, closed }))),
    place: async (cell: string, url: string | undefined) => void (await editCell(cell, (now) => ({ ...now, url }))),
    placeOf: async (cell: string) => (await store.get<Cell>("cells", cell))?.data.url,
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
