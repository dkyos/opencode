import { useCallback, useEffect, useRef, useState } from "react"
import type { SessionInfo } from "@opencode/client"
import { client, onEvent, onReconnect, sessionOf } from "./api"
import type { Subagent } from "./turns"

export type SubagentState = "running" | "done" | "failed" | "stopped"

export const isBusy = (session: SessionInfo) =>
  Boolean(session.time.busy && (!session.time.idle || session.time.busy > session.time.idle))

export function subagentState(session: SessionInfo): SubagentState {
  if (isBusy(session)) return "running"
  if (session.outcome === "failed") return "failed"
  return session.outcome === "interrupted" ? "stopped" : "done"
}

/** Subagents of a session by ID, theirs included, kept live. Their events carry their own session ID, not the parent's. */
export function useSubagents(sessionID: string | undefined) {
  const [agents, setAgents] = useState<ReadonlyMap<string, Subagent>>(new Map())
  const known = useRef(new Set<string>())
  const stale = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Loads of one child overlap; only the newest may be shown, or a finished one would seem to run on.
  const newest = useRef(new Map<string, number>())

  const load = useCallback(async (id: string, current: () => boolean, attempt = 0): Promise<void> => {
    const order = (newest.current.get(id) ?? 0) + 1
    newest.current.set(id, order)
    const latest = () => current() && newest.current.get(id) === order
    try {
      const [session, messages, permissions] = await Promise.all([
        client.session.get({ sessionID: id }),
        client.message.list({ sessionID: id, limit: 200, order: "desc" }),
        client.permission.list({ sessionID: id }),
      ])
      if (!latest()) return
      setAgents((prev) =>
        new Map(prev).set(id, { session, messages: [...messages.data].reverse(), permissions: [...permissions] }),
      )
    } catch {
      if (attempt >= 4 || !latest()) return
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt))
      if (latest()) return load(id, current, attempt + 1)
    }
  }, [])

  useEffect(() => {
    let stopped = false
    const current = () => !stopped
    known.current = new Set()
    stale.current = new Set()
    newest.current = new Map()
    setAgents(new Map())
    if (!sessionID) return
    // Subagents can start their own, whose permission requests need an answer just the same.
    const find = async (parentID: string): Promise<void> => {
      const children = await client.session.list({ parentID, limit: 50, order: "desc" }).catch(() => undefined)
      if (!children || stopped) return
      children.data.forEach((child) => known.current.add(child.id))
      await Promise.all(children.data.flatMap((child) => [load(child.id, current), find(child.id)]))
    }
    void find(sessionID)
    const offReconnect = onReconnect(() => void find(sessionID))
    const offEvent = onEvent((event) => {
      const id = sessionOf(event)
      if (!id || id === sessionID) return
      if (event.type === "session.created") {
        const parentID = (event.data as { parentID?: string }).parentID
        if (!parentID || (parentID !== sessionID && !known.current.has(parentID))) return
        known.current.add(id)
      }
      if (!known.current.has(id) || event.type.endsWith(".delta")) return
      stale.current.add(id)
      timer.current ??= setTimeout(() => {
        timer.current = undefined
        const ids = [...stale.current]
        stale.current.clear()
        ids.forEach((child) => void load(child, current))
      }, 400)
    })
    return () => {
      stopped = true
      clearTimeout(timer.current)
      timer.current = undefined
      offReconnect()
      offEvent()
    }
  }, [sessionID, load])

  return agents
}
