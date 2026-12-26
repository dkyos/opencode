import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react"
import type { ModelRef } from "@opencode/client"
import type { Terms } from "../plugin/terms"
import { client, errorText } from "./api"
import { ArtifactContext, collectArtifacts, locate, relativeTo, type Artifact } from "./artifacts"
import { AutoContext, nameOf, useAutoSteps } from "./auto"
import { chatActions, setSearch } from "./chat"
import { ArtifactPanel } from "./components/ArtifactPanel"
import { Aside } from "./components/Aside"
import { Composer } from "./components/Composer"
import { RETURN } from "./components/Connectors"
import { ContextMeter } from "./components/ContextMeter"
import { DutyPage, useWaits } from "./components/Duties"
import { FlowPage } from "./components/Flows"
import { GoalBar, GoalTerms } from "./components/GoalBar"
import { MemoryPage } from "./components/Memory"
import { Elsewhere, Nav } from "./components/Nav"
import { PriceSettings } from "./components/Prices"
import { ProjectList, ProjectPage } from "./components/Projects"
import { Queue } from "./components/Queue"
import { QuoteButton } from "./components/QuoteButton"
import { Settings } from "./components/Settings"
import { Sidebar } from "./components/Sidebar"
import { StylePage } from "./components/Styles"
import { Thread } from "./components/Thread"
import { Topbar } from "./components/Topbar"
import { canDictate, dictationModel } from "./dictation"
import { exportSession } from "./exporting"
import { useGoal } from "./goal"
import { useProjects } from "./projects"
import { openPage, PAGES, useRoute } from "./route"
import { loadSettings } from "./settings"
import { useConversation, useModels, useSessions } from "./store"
import { useSubagents } from "./subagents"
import { isMobile, useMobile } from "./useMobile"
import { useReading } from "./useReading"
import { useSending } from "./useSending"

export function App() {
  const [route, go, goProject] = useRoute()
  const waits = useWaits()
  const sessionID = route.session
  const { projects, reload: reloadProjects, setProjects } = useProjects()
  const mobile = useMobile()
  const [sidebar, setSidebar] = useState(() => !isMobile())
  const { sessions, reload: reloadSessions } = useSessions()
  const conversation = useConversation(sessionID)
  const subagents = useSubagents(sessionID)
  const autoSteps = useAutoSteps(sessionID)
  const { models, fallback, unsaved, picks, reload: reloadModels } = useModels()
  const auto = useMemo(() => ({ steps: autoSteps, name: nameOf(models) }), [autoSteps, models])
  const [model, setModel] = useState<ModelRef>()
  const [error, setError] = useState<string>()
  const outbox = useSending(sessionID, conversation)
  const { sending } = outbox
  const reading = useReading(sessionID, conversation, { subagents, sending })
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

  // The drawer starts closed on phones and the rail starts open on wide screens.
  useEffect(() => setSidebar(!mobile), [mobile])

  useLayoutEffect(() => {
    setQuote(undefined)
    setGoalMode(false)
    setGoalTerms({})
    setAsideOpen(false)
    setError(undefined)
    setPanel((current) => (current?.key || (current?.artifact && !current.artifact.path) ? undefined : current))
  }, [sessionID])

  const chat = chatActions({
    ...{ sessionID, conversation, sessions, go, reloadSessions, setError },
    title: session?.title,
    model: activeModel,
    search: searchDraft,
    directory: pageProject?.directory,
    goal: goalMode ? goalTerms : undefined,
    onGoal() {
      setGoalMode(false)
      setGoalTerms({})
    },
    sending: outbox,
    follow: reading.follow,
  })

  async function toggleSearch() {
    if (!session) return setSearchDraft(!searchDraft)
    try {
      await setSearch(session.id, !searchOn, session.permissions ?? [])
      void reloadSessions()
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
      onSend={chat.send}
      onStop={() => void chat.stop()}
      quote={quote}
      onQuoteDone={() => setQuote(undefined)}
      voice={voice}
      unsent={outbox.unsent}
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
          reading.jumpTo(messageID ? { sessionID: id, messageID } : undefined)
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
          <Nav
            route={route}
            waits={waits}
            onOpen={(page) => {
              openPage(page)
              if (mobile) setSidebar(false)
            }}
          />
        }
        footer={
          <>
          <Elsewhere />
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
          </>
        }
      />
      {asideOpen && sessionID ? <Aside sessionID={sessionID} onClose={() => setAsideOpen(false)} /> : null}
      {sessionID ? <QuoteButton key={sessionID} within={reading.scroller} onQuote={setQuote} /> : null}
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
        <Topbar
          title={
            sessionID
              ? (session?.title ?? "대화")
              : pageProject
                ? pageProject.name
                : route.page
                  ? PAGES[route.page]
                  : mobile
                    ? "Agent"
                    : ""
          }
          project={chatProject && sessionID ? chatProject.name : undefined}
          onProject={() => goProject(chatProject?.id)}
          onMenu={mobile ? () => setSidebar(true) : undefined}
          onNew={mobile ? () => go(undefined) : undefined}
          onAside={sessionID && conversation.messages.length ? () => setAsideOpen(true) : undefined}
          panel={Boolean(panel)}
          onPanel={() => (panel ? setPanel(undefined) : openArtifact())}
        >
          {sessionID && conversation.loaded === sessionID ? (
            <ContextMeter key={sessionID} sessionID={sessionID} busy={conversation.busy} onBusy={conversation.setBusy} />
          ) : null}
        </Topbar>
        {unsaved ? (
          <div className="error-box unsaved">
            저장된 대화를 불러오지 못해 지금은 아무것도 저장되지 않아요. 새 대화를 시작하기 전에 서버를 다시 시작해 주세요.
          </div>
        ) : null}
        {route.page === "styles" ? (
          <StylePage />
        ) : route.page === "duties" ? (
          <DutyPage />
        ) : route.page === "flows" ? (
          <FlowPage />
        ) : route.page === "memory" ? (
          <MemoryPage />
        ) : route.page === "projects" ? (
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
            <Thread
              conversation={conversation}
              reading={reading}
              sending={sending}
              subagents={subagents}
              directory={directory}
              actions={chat.messages}
              error={error ?? conversation.error}
            />
            <div className="dock">
              {reading.away ? (
                <button
                  className="to-bottom"
                  title="맨 아래로"
                  aria-label="맨 아래로"
                  onClick={reading.toEnd}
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
