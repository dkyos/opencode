import { useCallback, useEffect, useRef, useState } from "react"
import type {
  ModelInfo,
  ModelRef,
  PermissionRequest,
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageInfo,
} from "@opencode/client"
import { client, errorText, onEvent, onReconnect, sessionOf, type Event } from "./api"

/** Calls `fn` at most once per `ms`, always with the latest arguments, trailing edge included. */
function useThrottled(fn: () => void, ms: number) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef(fn)
  latest.current = fn
  useEffect(() => () => clearTimeout(timer.current), [])
  return useCallback(() => {
    if (timer.current) return
    timer.current = setTimeout(() => {
      timer.current = undefined
      latest.current()
    }, ms)
  }, [ms])
}

export function useSessions() {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    try {
      const result = await client.session.list({ limit: 100, order: "desc" })
      setSessions(result.data.filter((session) => !session.parentID && !session.time.archived))
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  const reload = useThrottled(load, 300)

  useEffect(() => {
    void load()
    const offEvent = onEvent((event) => {
      if (
        event.type === "session.created" ||
        event.type === "session.renamed" ||
        event.type === "session.deleted" ||
        event.type === "session.execution.succeeded" ||
        event.type === "session.execution.failed"
      )
        reload()
    })
    const offReconnect = onReconnect(reload)
    return () => {
      offEvent()
      offReconnect()
    }
  }, [load, reload])

  return { sessions, error, reload: load }
}

export type Conversation = {
  messages: SessionMessageInfo[]
  busy: boolean
  permissions: PermissionRequest[]
  error?: string
}

const RUN_START = new Set(["session.execution.started", "session.step.started"])
const RUN_END = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
])

/** Messages of one session, kept live: deltas are applied in place, everything else refetches. */
export function useConversation(sessionID: string | undefined) {
  const [state, setState] = useState<Conversation>({ messages: [], busy: false, permissions: [] })
  const current = useRef(sessionID)
  current.current = sessionID

  const load = useCallback(async () => {
    const id = current.current
    if (!id) return
    try {
      const [messages, permissions, session] = await Promise.all([
        // The API caps a page at 200: take the newest page and show it oldest first.
        client.message.list({ sessionID: id, limit: 200, order: "desc" }),
        client.permission.list({ sessionID: id }).catch(() => [] as PermissionRequest[]),
        client.session.get({ sessionID: id }),
      ])
      if (current.current !== id) return
      const busy = Boolean(session.time.busy && (!session.time.idle || session.time.busy > session.time.idle))
      setState((prev) => ({
        messages: [...messages.data].reverse(),
        permissions: [...permissions],
        busy: prev.busy || busy,
        error: undefined,
      }))
    } catch (err) {
      if (current.current === id) setState((prev) => ({ ...prev, error: errorText(err) }))
    }
  }, [])
  const reload = useThrottled(load, 120)

  useEffect(() => {
    setState({ messages: [], busy: false, permissions: [] })
    if (!sessionID) return
    void load()
    const offReconnect = onReconnect(reload)
    const offEvent = onEvent((event) => {
      if (sessionOf(event) !== sessionID) return
      apply(event)
    })
    return () => {
      offEvent()
      offReconnect()
    }

    function apply(event: Event) {
      if (event.type === "session.text.delta" || event.type === "session.reasoning.delta") {
        const kind = event.type === "session.text.delta" ? "text" : "reasoning"
        const { assistantMessageID, ordinal, delta } = event.data
        setState((prev) => ({ ...prev, busy: true, messages: appendDelta(prev.messages, assistantMessageID, ordinal, kind, delta) }))
        // The message may not exist locally yet (first delta of a new step): fetch it.
        if (!prev().messages.some((m) => m.id === assistantMessageID)) reload()
        return
      }
      if (event.type === "permission.asked") {
        const request = event.data as PermissionRequest
        setState((prev) => ({
          ...prev,
          permissions: [...prev.permissions.filter((p) => p.id !== request.id), request],
        }))
        return
      }
      if (event.type === "permission.replied") {
        const id = event.data.requestID
        setState((prev) => ({ ...prev, permissions: prev.permissions.filter((p) => p.id !== id) }))
        return
      }
      if (RUN_START.has(event.type)) setState((prev) => ({ ...prev, busy: true }))
      if (RUN_END.has(event.type)) setState((prev) => ({ ...prev, busy: false }))
      reload()
    }
  }, [sessionID, load, reload])

  // Read the latest state inside event handlers without re-subscribing.
  const latest = useRef(state)
  latest.current = state
  function prev() {
    return latest.current
  }

  const setBusy = useCallback((busy: boolean) => setState((p) => ({ ...p, busy })), [])
  return { ...state, reload: load, setBusy }
}

function appendDelta(
  messages: SessionMessageInfo[],
  messageID: string,
  ordinal: number,
  kind: "text" | "reasoning",
  delta: string,
): SessionMessageInfo[] {
  const index = messages.findIndex((m) => m.id === messageID)
  if (index < 0) return messages
  const message = messages[index] as SessionMessageAssistant
  const content = [...message.content]
  const part = content[ordinal]
  if (part && part.type === kind) content[ordinal] = { ...part, text: part.text + delta }
  else if (!part) content[ordinal] = kind === "text" ? { type: "text", text: delta } : { type: "reasoning", text: delta }
  else return messages
  const next = [...messages]
  next[index] = { ...message, content }
  return next
}

type SiteConfig = { defaultModel?: string | null; models?: string[] | null }

export function useModels() {
  const [models, setModels] = useState<ModelInfo[]>([])
  const [fallback, setFallback] = useState<ModelRef>()
  useEffect(() => {
    let stopped = false
    let attempt = 0
    const load = async () => {
      try {
        const [list, def, site] = await Promise.all([
          client.model.list({ types: ["chat"] }),
          client.model.default().catch(() => ({ data: null })),
          // The gateway's DEFAULT_MODEL ("provider/model"); absent under the Vite dev server.
          fetch("/agent.json")
            .then((r): Promise<SiteConfig> => (r.ok ? r.json() : Promise.resolve({})))
            .catch((): SiteConfig => ({})),
        ])
        // The gateway's MODELS allow list hides models this deployment cannot call.
        const allowed = site.models ? new Set(site.models) : undefined
        const usable = allowed ? list.data.filter((m) => allowed.has(`${m.providerID}/${m.id}`)) : list.data
        setModels(usable)
        const ref = (m: ModelInfo): ModelRef => ({ id: m.id, providerID: m.providerID })
        const wanted = site.defaultModel ?? ""
        const slash = wanted.indexOf("/")
        const configured = usable.find(
          (m) => slash > 0 && m.providerID === wanted.slice(0, slash) && m.id === wanted.slice(slash + 1),
        )
        const d = (def as { data: ModelRef | null }).data
        // Prefer a configured provider over the free "opencode" models that are always listed.
        const first = usable.find((m) => m.providerID !== "opencode") ?? usable[0]
        setFallback(configured ? ref(configured) : (d ?? (first ? ref(first) : undefined)))
        // The server's catalog can still be loading right after a cold start: ask again shortly.
        if (list.data.length === 0) retry()
      } catch {
        setModels([])
        retry()
      }
    }
    const retry = () => {
      if (stopped || attempt >= 10) return
      attempt++
      setTimeout(() => void (stopped || load()), Math.min(5000, 1000 * attempt))
    }
    void load()
    return () => {
      stopped = true
    }
  }, [])
  return { models, fallback }
}
