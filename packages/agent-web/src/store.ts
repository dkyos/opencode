import { useCallback, useEffect, useRef, useState } from "react"
import type {
  FormInfo,
  ModelInfo,
  ModelRef,
  PermissionRequest,
  SessionInboxUser,
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageInfo,
} from "@opencode/client"
import { client, errorText, onEvent, onReconnect, sessionOf, type Event } from "./api"
import { following, PAGE, withNewest } from "./paging"
import { isBusy } from "./subagents"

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

export function useSessions(archived = false) {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    try {
      const found: SessionInfo[] = []
      // Subagents' sessions are left out by the server: filtered here, they would use up the page.
      for (let cursor: string | undefined; found.length < 1000; ) {
        const page = await client.session.list(
          cursor ? { cursor, limit: 100 } : { parentID: null, archived, limit: 100, order: "desc" },
        )
        found.push(...page.data)
        cursor = page.cursor.next ?? undefined
        if (!cursor || page.data.length < 100) break
      }
      setSessions(found)
      setLoaded(true)
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    }
  }, [archived])
  const reload = useThrottled(load, 300)

  useEffect(() => {
    void load()
    const offEvent = onEvent((event) => {
      if (
        event.type === "session.created" ||
        event.type === "session.forked" ||
        event.type === "session.renamed" ||
        event.type === "session.deleted" ||
        event.type === "session.archived" ||
        event.type === "session.unarchived" ||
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

  return { sessions, loaded, error, reload: load }
}

export type Conversation = {
  /** The session these messages belong to, once they are loaded. */
  loaded?: string
  messages: SessionMessageInfo[]
  /** Where the messages before these are, when there are any. */
  older?: string
  busy: boolean
  permissions: PermissionRequest[]
  /** Questions the agent waits for. */
  forms: FormInfo[]
  /** Messages sent while the agent works that it has not read yet, oldest first. */
  queued: SessionInboxUser[]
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
const EMPTY: Conversation = { messages: [], busy: false, permissions: [], forms: [], queued: [] }

export function useConversation(sessionID: string | undefined) {
  const [state, setState] = useState(EMPTY)
  const current = useRef(sessionID)
  current.current = sessionID
  // Responses can arrive out of order, or describe the time before an event that is already shown. `started` numbers
  // the loads; `changed` counts what events and the user set here since.
  const started = useRef(0)
  const applied = useRef(0)
  const changed = useRef(0)
  const retry = useRef(() => {})
  /** Whose folder the questions of connected MCP servers are asked in. It does not change. */
  const directory = useRef<{ id: string; path: string }>(undefined)
  /** Set until a load that trusts only the server about `busy` has been shown. */
  const resyncing = useRef(false)

  const load = useCallback(async (resync = false) => {
    const id = current.current
    if (!id) return
    if (resync) resyncing.current = true
    const order = ++started.current
    const before = changed.current
    try {
      const [messages, permissions, forms, inbox, session] = await Promise.all([
        // The API caps a page at 200: take the newest page and show it oldest first.
        client.message.list({ sessionID: id, limit: PAGE, order: "desc" }),
        client.permission.list({ sessionID: id }).catch(() => [] as PermissionRequest[]),
        formsOf(id, directory.current?.id === id ? directory.current.path : undefined).catch(() => [] as FormInfo[]),
        client.session.inbox.list({ sessionID: id }).catch(() => []),
        client.session.get({ sessionID: id }),
      ])
      if (current.current !== id || order < applied.current) return
      directory.current = { id, path: session.location.directory }
      applied.current = order
      // Overtaken by an event: the messages are still news, the rest is asked for again.
      if (before !== changed.current) {
        setState((prev) => ({ ...prev, loaded: id, ...withNewest(prev, messages) }))
        return retry.current()
      }
      const busy = isBusy(session)
      const trusted = resyncing.current
      resyncing.current = false
      setState((prev) => ({
        loaded: id,
        ...withNewest(prev, messages),
        permissions: [...permissions],
        forms,
        queued: inbox.flatMap((item) => (item.type === "user" ? [item] : [])),
        // A prompt just sent is busy here before the server says so. After a dropped stream only the server knows: the
        // event that ended the run may be among the lost ones.
        busy: (!trusted && prev.busy) || busy,
        error: undefined,
      }))
    } catch (err) {
      if (current.current === id) setState((prev) => ({ ...prev, error: errorText(err) }))
    }
  }, [])
  const reload = useThrottled(load, 120)
  retry.current = reload

  useEffect(() => {
    changed.current++
    resyncing.current = false
    setState(EMPTY)
    if (!sessionID) return
    void load()
    const offReconnect = onReconnect(() => void load(true))
    const offEvent = onEvent((event) => {
      if (event.type.startsWith("form.") && sessionOf(event) === "global") return reload()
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
        changed.current++
        const request = event.data as PermissionRequest
        setState((prev) => ({
          ...prev,
          permissions: [...prev.permissions.filter((p) => p.id !== request.id), request],
        }))
        return
      }
      if (event.type === "permission.replied") {
        changed.current++
        const id = event.data.requestID
        setState((prev) => ({ ...prev, permissions: prev.permissions.filter((p) => p.id !== id) }))
        return
      }
      if (RUN_START.has(event.type) || RUN_END.has(event.type)) changed.current++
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

  const setBusy = useCallback((busy: boolean) => {
    changed.current++
    resyncing.current = false
    setState((p) => ({ ...p, busy }))
  }, [])
  /** Adds the page of messages before the ones shown. */
  const loadOlder = useCallback(async () => {
    const id = current.current
    const cursor = latest.current.older
    if (!id || !cursor) return
    try {
      const page = await client.message.list({ sessionID: id, limit: PAGE, cursor })
      // Asked for twice, or a reload began the list anew.
      setState((prev) =>
        current.current !== id || prev.older !== cursor
          ? prev
          : { ...prev, messages: [...page.data.toReversed(), ...prev.messages], older: following(page) },
      )
    } catch (err) {
      if (current.current === id) setState((prev) => ({ ...prev, error: errorText(err) }))
    }
  }, [])
  return { ...state, reload: load, loadOlder, setBusy }
}

/** Questions of a session, and those connected MCP servers ask: the server cannot tell which chat these belong to. */
async function formsOf(sessionID: string, known?: string) {
  const directory = known ?? (await client.session.get({ sessionID })).location.directory
  const [own, all] = await Promise.all([
    client.session.form.list({ sessionID }),
    client.form.list({ location: { directory } }).then(
      (result) => result.data,
      () => [],
    ),
  ])
  return [...own, ...all.filter((form) => form.sessionID === "global")] as FormInfo[]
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

export type SiteConfig = { defaultModel?: string | null; models?: string[] | null; auto?: string[]; workspace?: string; saving?: boolean; user?: { email: string; /** Where they connect services and approve writes. */ connections: string; /** Where an admin manages who may use the app. */ members?: string } | null }

/** The gateway's settings; none under the Vite dev server, which answers with the page. */
export async function siteConfig(): Promise<SiteConfig> {
  const res = await fetch("/agent.json")
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.headers.get("content-type")?.includes("json") ? res.json() : {}
}

export function useModels() {
  const [models, setModels] = useState<ModelInfo[]>([])
  /** The server could not read the saved state, so it saves nothing either (server/state.ts). */
  const [unsaved, setUnsaved] = useState(false)
  const [fallback, setFallback] = useState<ModelRef>()
  /** The models Auto picks from: "provider/model". */
  const [picks, setPicks] = useState<string[]>([])
  const reload = useRef(() => Promise.resolve(false))
  useEffect(() => {
    let stopped = false
    let attempt = 0
    let started = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const order = ++started
      try {
        const [list, def, site] = await Promise.all([
          client.model.list({ types: ["chat"] }),
          client.model.default().catch(() => ({ data: null })),
          siteConfig(),
        ])
        // A later load has asked since, and knows more.
        if (stopped || order !== started) return true
        setUnsaved(site.saving === false)
        setPicks(site.auto ?? [])
        // The gateway's MODELS allow list hides models this deployment cannot call.
        const allowed = site.models ? new Set(site.models) : undefined
        const usable = allowed ? list.data.filter((m) => allowed.has(`${m.providerID}/${m.id}`)) : list.data
        // Auto is no model of its own, so its place by release date says nothing.
        setModels(usable.toSorted((a, b) => Number(b.id === "auto") - Number(a.id === "auto")))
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
        // Right after a cold start the catalog fills in steps, Auto last. model.updated tells of each, unless it came
        // before the event stream was open: ask again shortly.
        if (list.data.length === 0 || (wanted && !configured)) retry()
        return true
      } catch {
        if (order === started) retry()
        return false
      }
    }
    const retry = () => {
      if (stopped || attempt >= 10) return
      attempt++
      clearTimeout(timer)
      timer = setTimeout(() => void load(), Math.min(5000, 1000 * attempt))
    }
    const refresh = () => {
      attempt = 0
      clearTimeout(timer)
      timer = setTimeout(() => void load(), 200)
    }
    reload.current = load
    void load()
    const offEvent = onEvent((event) => {
      if (event.type === "model.updated") refresh()
    })
    const offReconnect = onReconnect(refresh)
    return () => {
      stopped = true
      clearTimeout(timer)
      offEvent()
      offReconnect()
    }
  }, [])
  return { models, fallback, unsaved, picks, reload: () => reload.current() }
}
