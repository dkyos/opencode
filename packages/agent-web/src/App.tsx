import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ModelRef, SessionMessageAssistant, SessionMessageUser } from "@opencode/client"
import { client, errorText } from "./api"
import { exportSession } from "./exporting"
import { ArtifactContext, relativeTo, type Artifact } from "./artifacts"
import { ArtifactPanel } from "./components/ArtifactPanel"
import { Connectors } from "./components/Connectors"
import { applyFont, savedFont, type FontStyle } from "./font"
import { useConversation, useModels, useSessions } from "./store"
import { Sidebar } from "./components/Sidebar"
import { Composer, type Attachment } from "./components/Composer"
import { MessageView, Thinking, type MessageActions } from "./components/Message"
import { PermissionPrompt } from "./components/Permission"

function readRoute(): string | undefined {
  const match = window.location.hash.match(/^#\/s\/([^/?#]+)/)
  return match ? decodeURIComponent(match[1]) : undefined
}

function useRoute() {
  const [sessionID, setSessionID] = useState(readRoute)
  useEffect(() => {
    const onHash = () => setSessionID(readRoute())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  const go = useCallback((id?: string) => {
    window.location.hash = id ? `#/s/${encodeURIComponent(id)}` : "#/"
  }, [])
  return [sessionID, go] as const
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

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return "늦은 시간까지 수고가 많아요"
  if (hour < 12) return "좋은 아침이에요"
  if (hour < 18) return "좋은 오후예요"
  return "좋은 저녁이에요"
}

export function App() {
  const [sessionID, go] = useRoute()
  const mobile = useMedia(MOBILE)
  const [sidebar, setSidebar] = useState(() => !window.matchMedia(MOBILE).matches)
  const { sessions, reload: reloadSessions } = useSessions()
  const conversation = useConversation(sessionID)
  const { models, fallback } = useModels()
  const [model, setModel] = useState<ModelRef>()
  const [error, setError] = useState<string>()
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Side panel: closed, the workspace file list (no artifact), or one artifact.
  const [panel, setPanel] = useState<{ artifact?: Artifact } | undefined>()
  const session = sessions.find((s) => s.id === sessionID)
  const directory = session?.location.directory
  const [connectors, setConnectors] = useState(false)
  const [font, setFont] = useState<FontStyle>(savedFont)
  const chooseFont = (style: FontStyle) => {
    applyFont(style)
    setFont(style)
  }
  // Web search is on unless the session denies the websearch tool; a new chat keeps the choice until it exists.
  const [searchDraft, setSearchDraft] = useState(true)
  const searchOn = session
    ? !(session.permissions ?? []).some((rule) => rule.action === "websearch" && rule.effect === "deny")
    : searchDraft
  const openArtifact = useCallback(
    (artifact?: Artifact) => {
      setPanel({ artifact: artifact?.path ? { ...artifact, path: relativeTo(directory, artifact.path) } : artifact })
      if (mobile) setSidebar(false)
    },
    [directory, mobile],
  )
  const activeModel = session?.model ?? model ?? fallback

  useEffect(() => {
    document.title = session?.title ? `${session.title} · Agent` : "Agent"
  }, [session?.title])

  // Follow the stream while the reader is at the bottom; stop following once they scroll up.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [conversation.messages, conversation.permissions])

  // The drawer starts closed on phones and the rail starts open on wide screens.
  useEffect(() => setSidebar(!mobile), [mobile])

  useEffect(() => {
    pinned.current = true
    setError(undefined)
    setPanel((current) => (current?.artifact && !current.artifact.path ? undefined : current))
  }, [sessionID])

  async function prompt(id: string, text: string, files: ReadonlyArray<{ uri: string; name?: string }>) {
    pinned.current = true
    conversation.setBusy(true)
    await client.session.prompt({
      sessionID: id,
      text,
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

  async function send(text: string, files: Attachment[]) {
    setError(undefined)
    try {
      let id = sessionID
      if (!id) {
        const created = await client.session.create({ model: activeModel })
        id = created.id
        if (!searchDraft) await setSearch(id, false, created.permissions ?? [])
        go(id)
        void reloadSessions()
      }
      await prompt(id, text, files)
    } catch (err) {
      conversation.setBusy(false)
      setError(errorText(err))
    }
  }

  /** Drops `from` and everything after it (files the agent changed stay as they are), then asks again. */
  async function rewind(from: SessionMessageUser, text: string) {
    if (!sessionID) return
    setError(undefined)
    try {
      await client.session.revert.stage({ sessionID, messageID: from.id, files: false })
      await client.session.revert.commit({ sessionID })
      const files = (from.files ?? []).map((file) => ({ uri: `data:${file.mime};base64,${file.data}`, name: file.name }))
      await prompt(sessionID, text, files)
    } catch (err) {
      conversation.setBusy(false)
      setError(errorText(err))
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
        .find((m): m is SessionMessageUser => m.type === "user")
      if (asked) void rewind(asked, asked.text)
    },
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

  const visible = conversation.messages.filter((m) => m.type === "user" || m.type === "assistant" || m.type === "shell" || m.type === "compaction")
  const last = visible[visible.length - 1]
  const waiting = conversation.busy && (!last || last.type === "user")
  const lastAssistant = [...visible].reverse().find((m) => m.type === "assistant")
  const empty = !sessionID

  const composer = (
    <Composer
      busy={conversation.busy}
      models={models}
      model={activeModel}
      onModel={(m) => void chooseModel(m)}
      onSend={send}
      onStop={() => void stop()}
      autoFocus={!mobile}
      tools={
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
      }
      placeholder={empty ? "무엇을 도와드릴까요?" : "답장하기…"}
    />
  )

  return (
    <ArtifactContext.Provider value={openArtifact}>
    <div className={`app${panel ? " with-panel" : ""}`}>
      <Sidebar
        open={sidebar}
        mobile={mobile}
        sessions={sessions}
        current={sessionID}
        onSelect={(id) => {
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
          <button className="new-chat secondary" onClick={() => {
              setConnectors(true)
              if (mobile) setSidebar(false)
            }} title="커넥터">
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
              <path d="M8 12l4-4M7 9.5L5.2 11.3a2.5 2.5 0 003.5 3.5L10.5 13M13 10.5l1.8-1.8a2.5 2.5 0 00-3.5-3.5L9.5 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span>커넥터</span>
          </button>
          <div className="font-switch">
            <span>글꼴</span>
            <div className="segmented" role="group" aria-label="글꼴">
              <button className={font === "claude" ? "on" : ""} onClick={() => chooseFont("claude")} aria-pressed={font === "claude"}>
                Claude
              </button>
              <button className={font === "chatgpt" ? "on" : ""} onClick={() => chooseFont("chatgpt")} aria-pressed={font === "chatgpt"}>
                ChatGPT
              </button>
            </div>
          </div>
          </>
        }
      />
      {connectors ? <Connectors onClose={() => setConnectors(false)} /> : null}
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
          <div className="topbar-title">{session?.title ?? (sessionID ? "대화" : mobile ? "Agent" : "")}</div>
          <button
            className={`icon-btn topbar-files${panel ? " on" : ""}`}
            onClick={() => (panel ? setPanel(undefined) : openArtifact())}
            title="작업 파일"
            aria-label="작업 파일"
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
        {empty ? (
          <section className="welcome">
            <div className="welcome-inner">
              <h1 className="welcome-title">
                <span className="spark" aria-hidden>
                  ✦
                </span>
                {greeting()}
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
              }}
            >
              <div className="thread">
                {visible.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    live={conversation.busy && message === last}
                    last={message === lastAssistant}
                    actions={actions}
                  />
                ))}
                {waiting ? (
                  <div className="row assistant">
                    <Thinking />
                  </div>
                ) : null}
                {conversation.permissions.map((request) => (
                  <PermissionPrompt key={request.id} request={request} />
                ))}
                {error || conversation.error ? <div className="error-box">{error ?? conversation.error}</div> : null}
              </div>
            </div>
            <div className="dock">
              {composer}
              <div className="disclaimer">에이전트는 실수를 할 수 있습니다. 중요한 변경은 직접 확인하세요.</div>
            </div>
          </>
        )}
      </main>
      {panel ? (
        <ArtifactPanel
          artifact={panel.artifact}
          directory={directory}
          onOpen={(artifact) => openArtifact(artifact)}
          onClose={() => setPanel(undefined)}
        />
      ) : null}
    </div>
    </ArtifactContext.Provider>
  )
}
