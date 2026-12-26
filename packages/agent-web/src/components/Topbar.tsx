import type { ReactNode } from "react"

/** What is open, and the buttons for it. A button is there when there is something for it to do. */
export function Topbar({ title, project, panel, onProject, onMenu, onNew, onAside, onPanel, children }: {
  title: string
  /** Of the chat that is open. */
  project?: string
  /** Whether the side panel is open. */
  panel: boolean
  onProject: () => void
  onMenu?: () => void
  onNew?: () => void
  onAside?: () => void
  onPanel: () => void
  children: ReactNode
}) {
  return (
    <header className="topbar">
      {onMenu ? (
        <button className="icon-btn" onClick={onMenu} title="메뉴" aria-label="메뉴">
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
            <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      ) : null}
      <div className="topbar-title">
        {project ? (
          <>
            <button className="crumb" onClick={onProject}>
              {project}
            </button>
            <span className="crumb-sep">/</span>
          </>
        ) : null}
        {title}
      </div>
      {children}
      {onAside ? (
        <button
          className="icon-btn"
          onClick={onAside}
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
        onClick={onPanel}
        title="아티팩트·파일"
        aria-label="아티팩트·파일"
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
          <path d="M3 5.5A1.5 1.5 0 014.5 4H8l1.5 2h6A1.5 1.5 0 0117 7.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      </button>
      {onNew ? (
        <button className="icon-btn" onClick={onNew} title="새 대화" aria-label="새 대화">
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
            <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      ) : null}
    </header>
  )
}
