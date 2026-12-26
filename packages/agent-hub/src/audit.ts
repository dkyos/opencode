/** Who did what in the hub, kept for a year. What people write to their agents is not in it. */
import { newestFirst, type Store } from "@opencode/agent-connect/store"

export const ACTS = {
  "sign-in": "로그인",
  "member.ask": "사용 신청",
  "member.allow": "신청 허락",
  "member.decline": "신청 거절",
  "member.add": "구성원 추가",
  "member.role": "역할 변경",
  "member.stop": "사용 중지",
  "member.resume": "다시 사용",
  "member.remove": "목록에서 제거",
  "limit.member": "개인 한도 변경",
  "limit.all": "공통 설정 변경",
  "limit.hit": "한도 도달",
  "cell.restart": "에이전트 다시 시작",
  "data.export": "데이터 내려받기",
  "data.restore": "데이터 되돌리기",
  "data.delete": "데이터 삭제",
} as const
export type Act = keyof typeof ACTS
export type Entry = { at: number; act: Act; by: string; whom?: string; note?: string }

const KEEP = 365 * 24 * 60 * 60_000

export function createAudit(store: Store) {
  const hits = new Set<string>()
  let last = 0
  const add = async (act: Act, by: string, whom?: string, note?: string) => {
    // Two in the same moment keep their order.
    const at = (last = Math.max(last + 1, Date.now()))
    const entry: Entry = { at, act, by, ...(whom ? { whom } : {}), ...(note ? { note: note.slice(0, 500) } : {}) }
    await store.put("audit", newestFirst(at), entry, { version: null, expires: at + KEEP })
  }
  return {
    /** Fails when it cannot be written. What must not go unrecorded is done after it. */
    add,
    /** Once for each `key` while the hub runs. */
    async once(key: string, ...entry: Parameters<typeof add>) {
      if (hits.has(key)) return
      hits.add(key)
      await add(...entry).catch((err: Error) => {
        hits.delete(key)
        console.error(`audit: ${err.message}`)
      })
    },
    list: async (limit = 2000) => (await store.list<Entry>("audit", limit)).map((item) => item.data),
  }
}
export type Audit = ReturnType<typeof createAudit>
