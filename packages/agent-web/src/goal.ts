import { useCallback, useEffect, useRef, useState } from "react"
import type { Goal } from "@opencode/schema/goal"
import { client, errorText, onEvent, onReconnect } from "./api"

export type GoalState = Goal.State
export type GoalControl = "pause" | "resume" | "clear"

// The client reads only the names; the real definition would pull its schema library into the page.
const rpc = client.rpc({
  id: "opencode.goal",
  methods: { get: {} },
  events: { changed: {} },
} as unknown as typeof Goal.Definition)

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** `/goal` as text. A folder opened for the first time knows its commands a moment later, so a missing one is asked again. */
export async function sendGoal(sessionID: string, text: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.session.command({ sessionID, name: "goal", text })
    } catch (err) {
      if (attempt >= 5 || !/not found/i.test(errorText(err))) throw err
      await wait(1000)
    }
  }
}

/** The goal of a session: what the agent keeps working toward until a reviewer finds it met. */
export function useGoal(sessionID: string | undefined, directory: string | undefined) {
  const [goal, setGoal] = useState<GoalState | null>(null)
  const events = useRef(0)
  const load = useCallback(async () => {
    if (!sessionID || !directory) return
    const before = ++events.current
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const found = await rpc.get({ sessionID }, { location: { directory } })
        if (before === events.current) setGoal(found)
        return
      } catch {
        await wait(1000)
        if (before !== events.current) return
      }
    }
  }, [sessionID, directory])
  useEffect(() => {
    setGoal(null)
    void load()
    const offReconnect = onReconnect(() => void load())
    const offEvent = onEvent((event) => {
      if (event.type !== "rpc.opencode.goal.changed") return
      const data = event.data as { sessionID: string; goal: GoalState | null }
      if (data.sessionID !== sessionID) return
      events.current++
      setGoal(data.goal)
    })
    return () => {
      events.current++
      offReconnect()
      offEvent()
    }
  }, [sessionID, load])
  return goal
}

// What the server itself writes; a reviewer's reason is shown as it is.
const REASONS: [RegExp, string][] = [
  [/^Paused by the user/, "직접 멈췄어요"],
  // Also when the budget ran out (plugin/index.ts).
  [/^Stopped by the user/, "직접 멈췄거나 예산을 다 써서 멈췄어요"],
  [/^The server restarted/, "서버가 다시 시작돼 멈췄어요"],
  [/^Reached the limit of (\d+) rounds/, "$1번 이어서 했지만 끝나지 않았어요"],
  [/^Not making progress: /, "진전이 없어 멈췄어요: "],
  [/^The goal reviewer/, "결과를 검토하지 못해 멈췄어요"],
  [/^Nothing ran for (\d+) minutes.*/, "$1분 동안 진행이 없어 멈췄어요"],
  [/^The session failed: /, "오류로 멈췄어요: "],
]

export function goalReason(reason: string | undefined) {
  const known = REASONS.find(([pattern]) => reason && pattern.test(reason))
  return known ? reason!.replace(known[0], known[1]) : reason
}
