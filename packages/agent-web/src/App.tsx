import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { ModelRef, SessionMessageAssistant, SessionMessageUser } from "@opencode/client"
import { Identifier } from "@opencode/schema/identifier"
import { client, errorText } from "./api"
import { exportSession } from "./exporting"
import { ArtifactContext, collectArtifacts, locate, relativeTo, type Artifact } from "./artifacts"
import { ArtifactPanel } from "./components/ArtifactPanel"
import { RETURN } from "./components/Connectors"
import { Settings } from "./components/Settings"
import { ProjectList, ProjectPage } from "./components/Projects"
import { useProjects } from "./projects"
import { groupTurns, withSending, type Sending, type Entry } from "./turns"
import { loadSettings } from "./settings"
import { goToPlace, placeOf, readPlace, savePlace } from "./reading"
import { PriceSettings } from "./components/Prices"
import { siteConfig, useConversation, useModels, useSessions } from "./store"
import { useSubagents } from "./subagents"
import { AutoContext, nameOf, useAutoSteps } from "./auto"
import { canDictate, dictationModel } from "./dictation"
import { Aside } from "./components/Aside"
import { QuoteButton } from "./components/QuoteButton"
import { ContextMeter } from "./components/ContextMeter"
import { QuestionCard } from "./components/Question"
import { Queue } from "./components/Queue"
import { writeTerms, type Terms } from "../plugin/terms"
import { GoalBar, GoalTerms } from "./components/GoalBar"
import { sendGoal, useGoal } from "./goal"
import { StylePage } from "./components/Styles"
import { DutyPage, useWaits } from "./components/Duties"
import { FlowPage } from "./components/Flows"
import { MemoryPage } from "./components/Memory"
import { Sidebar } from "./components/Sidebar"
import { Composer, type Attachment, type Unsent } from "./components/Composer"
import { isGoalStart, MessageView, Thinking, TurnView, type MessageActions } from "./components/Message"
import { PermissionPrompt } from "./components/Permission"

/** #/s/<session>, #/projects, #/p/<project>, #/styles, #/duties, #/flows, #/memory, or the new-chat screen. */
type Route = { session?: string; projects?: boolean; project?: string; styles?: boolean; duties?: boolean; flows?: boolean; memory?: boolean }

function readRoute(): Route {
  const hash = window.location.hash
  const session = hash.match(/^#\/s\/([^/?#]+)/)
  if (session) return { session: decodeURIComponent(session[1]) }
  const project = hash.match(/^#\/p\/([^/?#]+)/)
  if (project) return { project: decodeURIComponent(project[1]) }
  if (hash.startsWith("#/projects")) return { projects: true }
  if (hash.startsWith("#/styles")) return { styles: true }
  if (hash.startsWith("#/duties")) return { duties: true }
  if (hash.startsWith("#/flows")) return { flows: true }
  if (hash.startsWith("#/memory")) return { memory: true }
  return {}
}

const Badge = ({ count }: { count: number }) =>
  count ? (
    <span className="nav-badge" aria-label={`확인할 일 ${count}개`}>
      {count}
    </span>
  ) : null

function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const onHash = () => setRoute(readRoute())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  const go = useCallback((id?: string) => {
    window.location.hash = id ? `#/s/${encodeURIComponent(id)}` : "#/"
  }, [])
  const goProject = useCallback((id?: string) => {
    window.location.hash = id ? `#/p/${encodeURIComponent(id)}` : "#/projects"
  }, [])
  return [route, go, goProject] as const
}

const MOBILE = "(max-width: 768px)"

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const onChange = () => setMatch(list.matches)
    list.addEventListener("change", onChange)
    return () => list.removeEventListener("change", onChange)
  }, [query])
  return match
}

/** What came before a reply was the user setting a goal. */
const isGoalEntry = (entry: Entry | undefined) => entry?.kind === "message" && isGoalStart(entry.message)

export function App() {
  const [route, go, goProject] = useRoute()
  const waits = useWaits()
  const sessionID = route.session
  const { projects, reload: reloadProjects, setProjects } = useProjects()
  const mobile = useMedia(MOBILE)
  const [sidebar, setSidebar] = useState(() => !window.matchMedia(MOBILE).matches)
  const { sessions, reload: reloadSessions } = useSessions()
  const conversation = useConversation(sessionID)
  const subagents = useSubagents(sessionID)
  const autoSteps = useAutoSteps(sessionID)
  const { models, fallback, unsaved, picks, reload: reloadModels } = useModels()
  const auto = useMemo(() => ({ steps: autoSteps, name: nameOf(models) }), [autoSteps, models])
  const [model, setModel] = useState<ModelRef>()
  const [error, setError] = useState<string>()
  const [unsent, setUnsent] = useState<Unsent & { sessionID: string | undefined }>()
  const [sent, setSending] = useState<Sending>()
  const arrived = Boolean(
    sent && [...conversation.messages, ...conversation.queued].some((item) => item.id === sent.message.id),
  )
  // Not once the server has it, or an edit that drops the message later would bring it back.
  useEffect(() => {
    if (arrived) setSending(undefined)
  }, [arrived])
  // The new chat has opened: from here on the message belongs to it, and the start page is empty again.
  useEffect(() => {
    if (sessionID) setSending((now) => now && { ...now, fresh: false })
  }, [sessionID])
  const sending =
    sent && !arrived && (sessionID ? sent.sessionID === sessionID : sent.fresh) ? sent : undefined
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const [quote, setQuote] = useState<string>()
  const [asideOpen, setAsideOpen] = useState(false)

  // Side panel: closed, the artifact and file list (nothing open), one version of a conversation artifact (key and
  // index; "latest" follows new versions as they arrive), or a loose artifact such as a file from the browser.
  const [panel, setPanel] = useState<{ artifact?: Artifact; key?: string; index?: number | "latest" } | undefined>()
  const session = sessions.find((s) => s.id === sessionID)
  const directory = session?.location.directory
  const groups = useMemo(() => collectArtifacts(conversation.messages), [conversation.messages])
  const openGroup = panel?.key ? groups.find((g) => g.key === panel.key) : undefined
  const openIndex = openGroup
    ? panel?.index === "latest" || panel?.index === undefined
      ? openGroup.versions.length - 1
      : Math.min(panel.index, openGroup.versions.length - 1)
    : 0
  const shown = openGroup ? openGroup.versions[openIndex] : panel?.artifact
  const shownArtifact = shown?.path ? { ...shown, path: relativeTo(directory, shown.path) } : shown
  // A connector's sign-in comes back here (server/connectors.ts).
  const [signedIn] = useState(() => new URLSearchParams(window.location.search).has("connector"))
  const [settingsOpen, setSettingsOpen] = useState(signedIn)
  useEffect(() => {
    if (!signedIn) return
    window.history.replaceState(null, "", window.location.pathname)
    window.location.hash = sessionStorage.getItem(RETURN) ?? "#/"
    sessionStorage.removeItem(RETURN)
  }, [signedIn])
  const [prefs, setPrefs] = useState(loadSettings)
  // The project page being viewed, or the project the open chat belongs to.
  const pageProject = route.project ? projects.find((p) => p.id === route.project) : undefined
  const chatProject = directory ? projects.find((p) => p.directory === directory) : undefined
  // Web search is on unless the session denies the websearch tool; a new chat keeps the choice until it exists.
  const [searchDraft, setSearchDraft] = useState(true)
  const searchOn = session
    ? !(session.permissions ?? []).some((rule) => rule.action === "websearch" && rule.effect === "deny")
    : searchDraft
  const openArtifact = useCallback(
    (artifact?: Artifact) => {
      const found = artifact ? locate(groups, artifact) : undefined
      if (found)
        setPanel({ key: found.group.key, index: found.index === found.group.versions.length - 1 ? "latest" : found.index })
      else setPanel({ artifact })
      if (mobile) setSidebar(false)
    },
    [groups, mobile],
  )
  const goal = useGoal(sessionID, directory)
  const [goalMode, setGoalMode] = useState(false)
  const [goalTerms, setGoalTerms] = useState<Omit<Terms, "text">>({})
  const activeModel = session?.model ?? model ?? fallback

  useEffect(() => {
    document.title = session?.title ? `${session.title} · Agent` : "Agent"
  }, [session?.title])

  // Follow the stream while the reader is at the bottom; stop following once they scroll up.
  // Opening a conversation again returns to where it was being read, once its messages are there.
  const returning = useRef<string>(undefined)
  /** A message the search found, to be shown once its conversation is loaded. */
  const [jump, setJump] = useState<{ sessionID: string; messageID: string }>()
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !sessionID) return
    if (conversation.loaded === sessionID && returning.current === sessionID) {
      returning.current = undefined
      const place = placeOf(sessionID)
      if (place && goToPlace(el, place)) {
        pinned.current = false
        setAway(true)
      }
    }
    if (conversation.loaded === sessionID && jump?.sessionID === sessionID) {
      const key = groupTurns(conversation.messages).find((entry) =>
        entry.kind === "turn" ? entry.messages.some((m) => m.id === jump.messageID) : entry.key === jump.messageID,
      )?.key
      // Further back than what is loaded: this runs again with the page before.
      if (!key && conversation.older) {
        pinned.current = false
        return void conversation.loadOlder()
      }
      setJump(undefined)
      if (key && goToPlace(el, { key, offset: 24 })) {
        pinned.current = false
        setAway(true)
        el.querySelector(`[data-entry="${key}"]`)?.animate(
          [{ background: "var(--surface-muted)" }, { background: "transparent" }],
          { duration: 2000, easing: "ease-in" },
        )
      }
    }
    // Older messages came in above: what was being read stays where it is.
    const before = growing.current
    if (before && conversation.messages[0]?.id !== before.first) {
      growing.current = undefined
      el.scrollTop = before.top + el.scrollHeight - before.height
    }
    if (pinned.current) el.scrollTop = el.scrollHeight
  }, [jump, sessionID, conversation.loaded, conversation.messages, conversation.permissions, conversation.forms, subagents, sending])
  const growing = useRef<{ first: string | undefined; top: number; height: number }>(undefined)
  const [loadingOlder, setLoadingOlder] = useState(false)
  async function showOlder() {
    const el = scroller.current
    if (!el) return
    pinned.current = false
    growing.current = { first: conversation.messages[0]?.id, top: el.scrollTop, height: el.scrollHeight }
    setLoadingOlder(true)
    await conversation.loadOlder()
    setLoadingOlder(false)
  }
  const placing = useRef<ReturnType<typeof setTimeout>>(undefined)
  function rememberPlace(el: HTMLElement) {
    clearTimeout(placing.current)
    if (!sessionID || conversation.loaded !== sessionID) return
    placing.current = setTimeout(() => el.isConnected && savePlace(sessionID, pinned.current ? undefined : readPlace(el)), 200)
  }

  // The drawer starts closed on phones and the rail starts open on wide screens.
  useEffect(() => setSidebar(!mobile), [mobile])

  useLayoutEffect(() => {
    clearTimeout(placing.current)
    returning.current = sessionID
    growing.current = undefined
    pinned.current = true
    setAway(false)
    setQuote(undefined)
    setGoalMode(false)
    setGoalTerms({})
    setAsideOpen(false)
    setError(undefined)
    setPanel((current) => (current?.key || (current?.artifact && !current.artifact.path) ? undefined : current))
  }, [sessionID])

  /** Shows a message before the server knows it. */
  function announce(text: string, files: ReadonlyArray<{ uri: string; name?: string }>, replaces?: string, later?: boolean): Sending {
    pinned.current = true
    const next: Sending = {
      message: {
        id: `msg_${Identifier.ascending()}`,
        type: "user",
        time: { created: Date.now() },
        text,
        files: files.map((file) => {
          const [, mime = "", data = ""] = file.uri.match(/^data:([^;,]*)[^,]*,(.*)$/s) ?? []
          return { mime, data, name: file.name, source: { type: "inline" } }
        }),
      },
      sessionID,
      fresh: !sessionID,
      queued: Boolean(sessionID && conversation.busy),
      later,
      replaces,
    }
    setSending(next)
    return next
  }

  async function prompt(
    id: string,
    { message, queued, later }: Sending,
    files: ReadonlyArray<{ uri: string; name?: string }>,
  ) {
    conversation.setBusy(true)
    await client.session.prompt({
      sessionID: id,
      id: message.id,
      text: message.text,
      delivery: queued && later ? "queue" : undefined,
      files: files.length ? files.map((file) => ({ uri: file.uri, name: file.name })) : undefined,
    })
  }

  async function setSearch(id: string, on: boolean, current: ReadonlyArray<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>) {
    const rest = current.filter((rule) => rule.action !== "websearch")
    await client.session.update({
      sessionID: id,
      permissions: on ? rest : [...rest, { action: "websearch", resource: "*", effect: "deny" }],
    })
  }

  async function toggleSearch() {
    if (!session) return setSearchDraft(!searchDraft)
    try {
      await setSearch(session.id, !searchOn, session.permissions ?? [])
      void reloadSessions()
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function send(text: string, files: Attachment[], later?: boolean) {
    setError(undefined)
    setUnsent(undefined)
    if (goalMode) return startGoal(text, files)
    const wasBusy = Boolean(sessionID && conversation.busy)
    let id = sessionID
    const next = announce(text, files, undefined, later)
    try {
      if (!id) {
        id = await createChat()
        setSending((now) => now && { ...now, sessionID: id })
        go(id)
        void reloadSessions()
      }
      await prompt(id, next, files)
    } catch (err) {
      failed(err, wasBusy, { text, files, sessionID: id })
    }
  }

  async function createChat(title?: string) {
    // Asked for now, not taken from what is loaded so far: without it the chat would work in a folder nobody saves.
    const directory = pageProject?.directory ?? (await siteConfig()).workspace
    const created = await client.session.create({ title, model: activeModel, location: directory ? { directory } : undefined })
    if (!searchDraft) await setSearch(created.id, false, created.permissions ?? [])
    return created.id
  }

  /** The agent works on until a reviewer finds the goal met. */
  async function startGoal(text: string, files: Attachment[]) {
    const wasBusy = Boolean(sessionID && conversation.busy)
    let id = sessionID
    try {
      if (files.length) throw new Error("목표에는 파일을 붙일 수 없어요. 파일은 먼저 메시지로 보내 주세요.")
      // The server would name the chat after the terms too.
      const own = goalTerms.check?.trim() || goalTerms.budget
      id ??= await createChat(own ? text.replace(/\s+/g, " ").trim().slice(0, 60) : undefined)
      await sendGoal(id, writeTerms({ ...goalTerms, text }))
      setGoalMode(false)
      setGoalTerms({})
      if (id === sessionID) return
      go(id)
      void reloadSessions()
    } catch (err) {
      failed(err, wasBusy, { text, files, sessionID })
      if (id !== sessionID) await client.session.remove({ sessionID: id! }).catch(() => {})
    }
  }

  /** The message goes back into the composer. An agent that was working still is: only the server knows better. */
  function failed(err: unknown, wasBusy: boolean, message: Unsent & { sessionID: string | undefined }) {
    setSending(undefined)
    conversation.setBusy(wasBusy)
    void conversation.reload(true)
    setUnsent(message)
    setError(errorText(err))
  }

  /** Drops `from` and everything after it (files the agent changed stay as they are), then asks again. */
  async function rewind(from: SessionMessageUser, text: string) {
    if (!sessionID) return
    setError(undefined)
    setUnsent(undefined)
    const files = (from.files ?? []).map((file) => ({ uri: `data:${file.mime};base64,${file.data}`, name: file.name }))
    const next = announce(text, files, from.id)
    try {
      // Staged only: the server drops the old messages together with accepting the new one, never without it.
      await client.session.revert.stage({ sessionID, messageID: from.id, files: false })
      await prompt(sessionID, next, files)
    } catch (err) {
      // Refused while a run is on, i.e. when the prompt did arrive and only its response was lost.
      await client.session.revert.clear({ sessionID }).catch(() => {})
      failed(err, false, {
        sessionID,
        text,
        files: files.map((file, i) => ({
          id: crypto.randomUUID(),
          name: file.name ?? "첨부 파일",
          mime: from.files![i]!.mime,
          uri: file.uri,
          size: Math.floor(from.files![i]!.data.length * 0.75),
        })),
      })
    }
  }

  const actions: MessageActions = {
    enabled: !conversation.busy,
    onEdit: (message, text) => void rewind(message, text),
    onRetry: (message: SessionMessageAssistant) => {
      const index = conversation.messages.findIndex((m) => m.id === message.id)
      const asked = conversation.messages
        .slice(0, index)
        .reverse()
        .find((m) => m.type === "user" || isGoalStart(m))
      if (asked?.type === "user") void rewind(asked, asked.text)
    },
    onFork: (message) => void fork(message),
  }

  async function fork(reply: SessionMessageAssistant) {
    if (!sessionID) return
    try {
      const index = conversation.messages.findIndex((m) => m.id === reply.id)
      const next = conversation.messages.slice(index + 1).find((m) => m.type === "user" || isGoalStart(m))
      const created = await client.session.fork({ sessionID, before: next?.id })
      // The server names it "… (fork #1)".
      const base = (session?.title ?? "대화").replace(/ \(갈래 \d+\)$/, "")
      const count = sessions.filter((s) => s.title?.startsWith(`${base} (갈래 `)).length
      await client.session.update({ sessionID: created.id, title: `${base} (갈래 ${count + 1})` })
      await reloadSessions()
      go(created.id)
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function rename(id: string, title: string) {
    try {
      await client.session.update({ sessionID: id, title })
      void reloadSessions()
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function stop() {
    if (!sessionID) return
    try {
      await client.session.interrupt({ sessionID })
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function chooseModel(next: ModelRef) {
    setModel(next)
    if (!sessionID) return
    try {
      await client.session.switchModel({ sessionID, model: next })
      void reloadSessions()
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function remove(id: string) {
    try {
      await client.session.remove({ sessionID: id })
      if (id === sessionID) go(undefined)
      void reloadSessions()
    } catch (err) {
      setError(errorText(err))
    }
  }

  const visible = withSending(conversation.messages, sending).filter((m) => m.type === "user" || m.type === "assistant" || m.type === "shell" || m.type === "compaction" || isGoalStart(m))
  const last = visible[visible.length - 1]
  const waiting = (conversation.busy || Boolean(sending)) && conversation.forms.length === 0 && (!last || last.type === "user" || last.type === "synthetic")
  const entries = groupTurns(visible)
  const lastTurn = entries.findLast((entry) => entry.kind === "turn")
  const empty = !sessionID && !sending
  const projectChats = pageProject ? sessions.filter((s) => s.location.directory === pageProject.directory) : []

  const voice = canDictate() ? dictationModel(models, fallback) : undefined
  const composer = (
    <>
    {goalMode ? <GoalTerms terms={goalTerms} onChange={setGoalTerms} /> : null}
    <Composer
      busy={conversation.busy}
      models={models}
      model={activeModel}
      onModel={(m) => void chooseModel(m)}
      onSend={send}
      onStop={() => void stop()}
      quote={quote}
      onQuoteDone={() => setQuote(undefined)}
      voice={voice}
      unsent={unsent?.sessionID === sessionID ? unsent : undefined}
      autoFocus={!mobile}
      tools={
        <>
        <button
          className={`tool-toggle${searchOn ? " on" : ""}`}
          onClick={() => void toggleSearch()}
          title={searchOn ? "웹 검색 켜짐" : "웹 검색 꺼짐"}
          aria-pressed={searchOn}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M2 8h12M8 2c2 2.2 2 9.8 0 12M8 2c-2 2.2-2 9.8 0 12" fill="none" stroke="currentColor" strokeWidth="1.3" />
          </svg>
          <span>웹 검색</span>
        </button>
        <button
          className={`tool-toggle${goalMode ? " on" : ""}`}
          onClick={() => setGoalMode(!goalMode)}
          title="목표를 이룰 때까지 결과를 검토하며 이어서 작업해요"
          aria-pressed={goalMode}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
          </svg>
          <span>목표</span>
        </button>
        </>
      }
      placeholder={goalMode ? "이룰 목표와 확인할 기준을 적어 주세요" : pageProject ? `${pageProject.name}에서 새 대화 시작` : "무엇이든 물어보세요"}
    />
    </>
  )

  return (
    <AutoContext.Provider value={auto}>
    <ArtifactContext.Provider value={openArtifact}>
    <div className={`app${panel ? " with-panel" : ""}`}>
      <Sidebar
        open={sidebar}
        mobile={mobile}
        sessions={sessions}
        current={sessionID}
        onSelect={(id, messageID) => {
          setJump(messageID ? { sessionID: id, messageID } : undefined)
          go(id)
          if (mobile) setSidebar(false)
        }}
        onNew={() => {
          go(undefined)
          if (mobile) setSidebar(false)
        }}
        onToggle={() => setSidebar(!sidebar)}
        onDelete={(id) => void remove(id)}
        onRename={(id, title) => void rename(id, title)}
        onExport={(id, title) => void exportSession(id, title).catch((err) => setError(errorText(err)))}
        extra={
          <>
          <button
            className={`new-chat secondary${route.projects || route.project ? " active" : ""}`}
            onClick={() => {
              goProject(undefined)
              if (mobile) setSidebar(false)
            }}
            title="프로젝트"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M3 5.5A1.5 1.5 0 014.5 4H8l1.5 2h6A1.5 1.5 0 0117 7.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            <span>프로젝트</span>
          </button>
          <button
            className={`new-chat secondary${route.duties ? " active" : ""}`}
            onClick={() => {
              window.location.hash = "#/duties"
              if (mobile) setSidebar(false)
            }}
            title="업무 에이전트"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M10 9.5a3 3 0 100-6 3 3 0 000 6zM4 16.5c.5-3 2.8-4.5 6-4.5s5.5 1.5 6 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>업무 에이전트</span>
            <Badge count={waits.duties} />
          </button>
          <button
            className={`new-chat secondary${route.flows ? " active" : ""}`}
            onClick={() => {
              window.location.hash = "#/flows"
              if (mobile) setSidebar(false)
            }}
            title="반복 업무"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M3.5 5.5l1.3 1.3L7 4.5M3.5 14l1.3 1.3L7 13M10 6h6.5M10 14.5h6.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>반복 업무</span>
            <Badge count={waits.flows} />
          </button>
          <button
            className={`new-chat secondary${route.memory ? " active" : ""}`}
            onClick={() => {
              window.location.hash = "#/memory"
              if (mobile) setSidebar(false)
            }}
            title="기억"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M5.5 3.5h9v13L10 13.3l-4.5 3.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            <span>기억</span>
          </button>
          <button
            className={`new-chat secondary${route.styles ? " active" : ""}`}
            onClick={() => {
              window.location.hash = "#/styles"
              if (mobile) setSidebar(false)
            }}
            title="답변 스타일"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M12.8 4.2l3 3L7.5 15.5l-3.7.7.7-3.7zM11 6l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            <span>답변 스타일</span>
          </button>
          </>
        }
        footer={
          <button
            className="new-chat secondary"
            onClick={() => {
              setSettingsOpen(true)
              if (mobile) setSidebar(false)
            }}
            title="설정"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <span>설정</span>
          </button>
        }
      />
      {asideOpen && sessionID ? <Aside sessionID={sessionID} onClose={() => setAsideOpen(false)} /> : null}
      {sessionID ? <QuoteButton key={sessionID} within={scroller} onQuote={setQuote} /> : null}
      {settingsOpen ? (
        <Settings
          initialTab={signedIn ? "connectors" : "general"}
          prefs={prefs}
          onChange={setPrefs}
          onClose={() => setSettingsOpen(false)}
          prices={<PriceSettings models={models} auto={picks} onReload={reloadModels} />}
          onOpenChat={(id) => {
            setSettingsOpen(false)
            if (mobile) setSidebar(false)
            go(id)
          }}
          onChatsChanged={(gone) => {
            if (sessionID && gone.includes(sessionID)) go(undefined)
            void reloadSessions()
          }}
        />
      ) : null}
      {mobile && sidebar ? <div className="backdrop" onClick={() => setSidebar(false)} aria-hidden /> : null}
      <main className="main">
        <header className="topbar">
          {mobile ? (
            <button className="icon-btn" onClick={() => setSidebar(true)} title="메뉴" aria-label="메뉴">
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
                <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
          <div className="topbar-title">
            {chatProject && sessionID ? (
              <>
                <button className="crumb" onClick={() => goProject(chatProject.id)}>
                  {chatProject.name}
                </button>
                <span className="crumb-sep">/</span>
              </>
            ) : null}
            {sessionID
              ? (session?.title ?? "대화")
              : pageProject
                ? pageProject.name
                : route.projects
                  ? "프로젝트"
                  : route.styles
                    ? "답변 스타일"
                  : route.duties
                    ? "업무 에이전트"
                  : route.flows
                    ? "반복 업무"
                  : route.memory
                    ? "기억"
                  : mobile
                    ? "Agent"
                    : ""}
          </div>
          {sessionID && conversation.loaded === sessionID ? (
            <ContextMeter
              key={sessionID}
              sessionID={sessionID}
              busy={conversation.busy}
              onBusy={conversation.setBusy}
            />
          ) : null}
          {sessionID && conversation.messages.length ? (
            <button
              className="icon-btn"
              onClick={() => setAsideOpen(true)}
              title="잠깐 질문 (대화에 남지 않음)"
              aria-label="잠깐 질문"
            >
              <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
                <path
                  d="M4.5 4h11A1.5 1.5 0 0117 5.5v7a1.5 1.5 0 01-1.5 1.5H9l-3.5 3v-3h-1A1.5 1.5 0 013 12.5v-7A1.5 1.5 0 014.5 4z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
                <path d="M8.3 7.6a1.8 1.8 0 113 1.4c-.7.5-1.3.8-1.3 1.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                <circle cx="10" cy="12" r="0.8" fill="currentColor" />
              </svg>
            </button>
          ) : null}
          <button
            className={`icon-btn topbar-files${panel ? " on" : ""}`}
            onClick={() => (panel ? setPanel(undefined) : openArtifact())}
            title="아티팩트·파일"
            aria-label="아티팩트·파일"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M3 5.5A1.5 1.5 0 014.5 4H8l1.5 2h6A1.5 1.5 0 0117 7.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </button>
          {mobile ? (
            <button className="icon-btn" onClick={() => go(undefined)} title="새 대화" aria-label="새 대화">
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
                <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </header>
        {unsaved ? (
          <div className="error-box unsaved">
            저장된 대화를 불러오지 못해 지금은 아무것도 저장되지 않아요. 새 대화를 시작하기 전에 서버를 다시 시작해 주세요.
          </div>
        ) : null}
        {route.styles ? (
          <StylePage />
        ) : route.duties ? (
          <DutyPage />
        ) : route.flows ? (
          <FlowPage />
        ) : route.memory ? (
          <MemoryPage />
        ) : route.projects ? (
          <ProjectList
            projects={projects}
            onOpen={(id) => goProject(id)}
            onCreated={(created) => {
              setProjects((list) => [created, ...list])
              goProject(created.id)
            }}
          />
        ) : route.project && !sending ? (
          pageProject ? (
            <ProjectPage
              key={pageProject.id}
              project={pageProject}
              chats={projectChats}
              composer={
                <>
                  {composer}
                  {error ? <div className="error-box">{error}</div> : null}
                </>
              }
              onChange={(next) => setProjects((list) => list.map((p) => (p.id === next.id ? next : p)))}
              onDeleted={() => {
                void reloadProjects()
                goProject(undefined)
              }}
              onSelectChat={(id) => go(id)}
              onBack={() => goProject(undefined)}
            />
          ) : (
            <section className="page">
              <div className="page-inner">
                <p className="page-empty">프로젝트를 불러오는 중이거나 찾을 수 없습니다.</p>
              </div>
            </section>
          )
        ) : empty ? (
          <section className="welcome">
            <div className="welcome-inner">
              <h1 className="welcome-title">
                무엇을 도와드릴까요?
              </h1>
              {composer}
              {error ? <div className="error-box">{error}</div> : null}
              {models.length === 0 ? (
                <p className="hint">사용할 모델이 없습니다. 서버에 GOOGLE_CLOUD_PROJECT(Vertex AI) 또는 모델 제공자 API 키를 설정하세요.</p>
              ) : null}
            </div>
          </section>
        ) : (
          <>
            <div
              className="scroller"
              ref={scroller}
              onScroll={(e) => {
                const el = e.currentTarget
                pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
                setAway(!pinned.current)
                rememberPlace(el)
              }}
            >
              <div className="thread">
                {conversation.older ? (
                  <button className="btn ghost older" onClick={() => void showOlder()} disabled={loadingOlder}>
                    {loadingOlder ? "불러오는 중…" : "이전 메시지 더 보기"}
                  </button>
                ) : null}
                {entries.map((entry, i) => (
                  <div key={entry.key} data-entry={entry.key}>
                    {entry.kind === "turn" ? (
                      <TurnView
                        messages={entry.messages}
                        live={conversation.busy && entry === entries.at(-1)}
                        // A goal is no message to ask again: regenerating would drop what came before it.
                        last={entry === lastTurn && !isGoalEntry(entries[i - 1])}
                        actions={actions}
                        agents={subagents}
                      />
                    ) : (
                      <MessageView message={entry.message} actions={actions} />
                    )}
                  </div>
                ))}
                {waiting ? (
                  <div className="row assistant">
                    <Thinking />
                  </div>
                ) : null}
                {/* A subagent waits for its permissions just the same, but nobody has its thread open. */}
                {[...conversation.permissions, ...[...subagents.values()].flatMap((agent) => agent.permissions)].map(
                  (request) => (
                    <PermissionPrompt key={request.id} request={request} />
                  ),
                )}
                {conversation.forms.map((form) => (
                  <QuestionCard key={form.id} form={form} directory={directory} />
                ))}
                {error || conversation.error ? <div className="error-box">{error ?? conversation.error}</div> : null}
              </div>
            </div>
            <div className="dock">
              {away ? (
                <button
                  className="to-bottom"
                  title="맨 아래로"
                  aria-label="맨 아래로"
                  onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
                    <path d="M8 3v10M3.5 8.5L8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : null}
              {sessionID && goal ? <GoalBar sessionID={sessionID} goal={goal} /> : null}
              {conversation.queued.length || sending?.queued ? (
                <Queue
                  items={conversation.queued}
                  sending={sending?.queued ? sending.message.text : undefined}
                  onChange={() => void conversation.reload()}
                />
              ) : null}
              {composer}
              <div className="disclaimer">에이전트는 실수를 할 수 있습니다. 중요한 정보는 직접 확인하세요.</div>
            </div>
          </>
        )}
      </main>
      {panel ? (
        <ArtifactPanel
          artifact={shownArtifact}
          directory={directory}
          onOpen={(artifact) => openArtifact(artifact)}
          onClose={() => setPanel(undefined)}
          groups={groups}
          version={
            openGroup
              ? {
                  index: openIndex,
                  count: openGroup.versions.length,
                  pick: (index) =>
                    setPanel({ key: openGroup.key, index: index === openGroup.versions.length - 1 ? "latest" : index }),
                }
              : undefined
          }
        />
      ) : null}
    </div>
    </ArtifactContext.Provider>
    </AutoContext.Provider>
  )
}
