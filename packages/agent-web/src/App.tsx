import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ModelRef, SessionMessageAssistant, SessionMessageUser } from "@opencode/client"
import { client, errorText } from "./api"
import { exportSession } from "./exporting"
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

  const session = sessions.find((s) => s.id === sessionID)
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

  async function send(text: string, files: Attachment[]) {
    setError(undefined)
    try {
      let id = sessionID
      if (!id) {
        const created = await client.session.create({ model: activeModel })
        id = created.id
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
      placeholder={empty ? "무엇을 도와드릴까요?" : "답장하기…"}
    />
  )

  return (
    <div className="app">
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
      />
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
    </div>
  )
}
