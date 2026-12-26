/** What happens to people and their data, whoever asks for it. All of it is on record. */
import type { Audit } from "./audit"
import type { Cells } from "./cells"
import { Refused, type Member, type Members } from "./members"
import type { Objects } from "./objects"
import { STATE } from "./service"
import type { Usage } from "./usage"

const DAY = 24 * 60 * 60_000
/** In place of an email, for what the hub does by itself. */
export const ITSELF = "자동"

export type Care = ReturnType<typeof createCare>

export function createCare(options: {
  members: Members
  cells: Cells
  objects: Objects
  audit: Audit
  usage: Usage
  /** Deletes a person's connections. */
  forget: (email: string) => Promise<void>
}) {
  const { members, cells, objects, audit } = options
  const versions = (member: Member) => objects.versions(member.cell, STATE)
  /** Of everybody, by cell. */
  const all = () => objects.all(STATE)
  const gone = (member: Member) => {
    if (member.active) throw new Refused("먼저 사용을 중지해 주세요.")
  }

  async function wipe(by: string, member: Member) {
    gone(member)
    await audit.add("data.delete", by, member.email)
    // The part that can fail comes first: what is left can be deleted again.
    await options.forget(member.email)
    await cells.stop(member.cell, async () => {
      await objects.clear(member.cell)
      await cells.clear(member.cell)
    })
  }

  return {
    versions,
    all,
    wipe,
    async stop(by: string, member: Member) {
      // From here on the person gets nowhere. The cell may still save, and then its key ends too.
      await members.change(member.email, { active: false, left: Date.now() })
      await audit.add("member.stop", by, member.email)
      await cells.stop(member.cell, () => members.close(member.cell, true))
    },
    async resume(by: string, member: Member) {
      await members.change(member.email, { active: true, left: undefined })
      await members.close(member.cell, false)
      await audit.add("member.resume", by, member.email)
    },
    async remove(by: string, member: Member) {
      gone(member)
      if ((await versions(member)).length) throw new Refused("먼저 데이터를 삭제해 주세요.")
      await options.forget(member.email)
      await audit.add("member.remove", by, member.email)
      await members.remove(member.email)
    },
    async restart(by: string, member: Member) {
      await audit.add("cell.restart", by, member.email)
      await cells.stop(member.cell)
    },
    /** Goes back to an older version. What the cell holds now is saved before, and can be gone back to as well. */
    async restore(by: string, member: Member, generation: string) {
      const version = (await versions(member)).find((item) => item.generation === generation)
      if (!version) throw new Refused("없는 버전이에요.")
      const when = new Date(version.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })
      await audit.add("data.restore", by, member.email, `${when} 버전으로`)
      await cells.stop(member.cell, async () => {
        if (!(await objects.restore(member.cell, STATE, generation)))
          throw new Refused("그 사이에 정리된 버전이에요. 다른 버전을 골라 주세요.")
        await cells.clear(member.cell)
      })
    },
    /** Holds what a person wrote to their agent, so it is given out only after they left, for a reason on record. */
    async pack(by: string, member: Member, reason: string) {
      gone(member)
      if (reason.trim().length < 5) throw new Refused("내려받는 이유를 적어 주세요. 기록에 남아요.")
      const found = await objects.find(member.cell, STATE)
      if (!found) throw new Refused("저장된 데이터가 없어요.")
      await audit.add("data.export", by, member.email, reason.trim())
      return found.body()
    },
    /** When the data of somebody who left is deleted. */
    due: (member: Member, keep: number) =>
      keep > 0 && !member.active && member.left ? member.left + keep * DAY : undefined,
    async sweep() {
      const { keep } = await options.usage.settings()
      for (const member of await members.list()) {
        const due = this.due(member, keep)
        if (due === undefined || due > Date.now() || !(await versions(member)).length) continue
        await wipe(ITSELF, member).catch((err: Error) => console.error(`sweep: ${member.cell}: ${err.message}`))
      }
    },
  }
}

/** Has the connection gateway delete what it has of a person. */
export async function forgetAt(url: string, key: string, email: string) {
  const res = await fetch(`${url}/people`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`the connection gateway answered ${res.status}`)
}
