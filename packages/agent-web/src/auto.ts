import { createContext, useContext, useEffect, useState } from "react"
import type { ModelInfo } from "@opencode/client"
import type { AutoStep } from "../server/auto"
import { onEvent, onReconnect } from "./api"

/** The model messages name is always the one that answered. This tells which of them Auto chose, and why. */
type Auto = { steps: Readonly<Record<string, AutoStep>>; name: (modelID: string) => string }
export const AutoContext = createContext<Auto>({ steps: {}, name: (id) => id })
export const useAuto = () => useContext(AutoContext)

export const TIER_LABEL: Record<AutoStep["tier"], string> = { fast: "빠름", balanced: "균형", strong: "고성능" }

export const nameOf = (models: ModelInfo[]) => (modelID: string) =>
  models.find((model) => model.id === modelID)?.name ?? modelID

export function useAutoSteps(sessionID: string | undefined) {
  const [steps, setSteps] = useState<Auto["steps"]>({})
  useEffect(() => {
    setSteps({})
    if (!sessionID) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      timer = undefined
      const res = await fetch(`/agent-api/auto?session=${encodeURIComponent(sessionID)}`).catch(() => undefined)
      if (stopped || !res?.ok) return
      const next = await res.json().catch(() => undefined)
      if (!stopped && next) setSteps(next)
    }
    void load()
    const offReconnect = onReconnect(() => void load())
    // The log follows the same events a moment later.
    const offEvent = onEvent((event) => {
      if (event.type === "session.step.started" || event.type === "session.step.ended")
        timer ??= setTimeout(() => void load(), 300)
    })
    return () => {
      stopped = true
      clearTimeout(timer)
      offReconnect()
      offEvent()
    }
  }, [sessionID])
  return steps
}
