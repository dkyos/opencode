import { useEffect, useRef, useState } from "react"
import type { SessionInfo } from "@opencode/client"
import { searchChats, type Found } from "../search"

type Props = {
  open: boolean
  mobile: boolean
  sessions: SessionInfo[]
  current?: string
  /** `messageID` is the message a search found. */
  onSelect: (id: string, messageID?: string) => void
  onNew: () => void
  onToggle: () => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => void
  onExport: (id: string, title: string) => void
  extra?: React.ReactNode
  /** Pinned to the bottom of the sidebar (settings). */
  footer?: React.ReactNode
}

function group(time: number): string {
  const day = 24 * 60 * 60 * 1000
  const age = Date.now() - time
  if (age < day) return "오늘"
  if (age < 2 * day) return "어제"
  if (age < 7 * day) return "지난 7일"
  if (age < 30 * day) return "지난 30일"
  return "이전"
}

function Item({
  session,
  active,
  onSelect,
  onDelete,
  onRename,
  onExport,
}: {
  session: SessionInfo
  active: boolean
  onSelect: () => void
  onDelete: () => void
  onRename: (title: string) => void
  onExport: () => void
}) {
  const [menu, setMenu] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(session.title ?? "")
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener("mousedown", close)
    return () => document.removeEventListener("mousedown", close)
  }, [menu])

  if (renaming)
    return (
      <form
        className="history-item active"
        onSubmit={(e) => {
          e.preventDefault()
          setRenaming(false)
          if (draft.trim() && draft.trim() !== session.title) onRename(draft.trim())
        }}
      >
        <input
          className="rename-input"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setRenaming(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setRenaming(false)
          }}
        />
      </form>
    )

  return (
    <div ref={ref} className={`history-item ${active ? "active" : ""}`}>
      <button className="history-title" onClick={onSelect} title={session.title}>
        {session.title || "새 대화"}
      </button>
      <button className="history-more" title="더 보기" aria-label="더 보기" onClick={() => setMenu(!menu)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
          <circle cx="8" cy="8" r="1.2" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
        </svg>
      </button>
      {menu ? (
        <div className="menu" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              setMenu(false)
              setDraft(session.title ?? "")
              setRenaming(true)
            }}
          >
            이름 변경
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setMenu(false)
              onExport()
            }}
          >
            내보내기 (Markdown)
          </button>
          <button
            role="menuitem"
            className="danger"
            onClick={() => {
              setMenu(false)
              if (confirm("이 대화를 삭제할까요?")) onDelete()
            }}
          >
            삭제
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function Sidebar(props: Props) {
  const { open, mobile, sessions, current, onSelect, onNew, onToggle } = props
  const [query, setQuery] = useState("")
  const [found, setFound] = useState<{ query: string; list: Found[]; failed?: boolean }>()
  const wanted = query.trim()
  const searching = wanted.length > 1
  useEffect(() => {
    if (!searching) return setFound(undefined)
    let stale = false
    const timer = setTimeout(
      () =>
        void searchChats(wanted).then(
          (list) => stale || setFound({ query: wanted, list }),
          () => stale || setFound({ query: wanted, list: [], failed: true }),
        ),
      250,
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [wanted, searching])
  const needle = query.trim().toLowerCase()
  const shown = needle ? sessions.filter((s) => (s.title || "새 대화").toLowerCase().includes(needle)) : sessions
  const groups: Array<[string, SessionInfo[]]> = []
  for (const session of shown) {
    const label = group(session.time.updated)
    const last = groups[groups.length - 1]
    if (last && last[0] === label) last[1].push(session)
    else groups.push([label, [session]])
  }

  // On phones the sidebar is a drawer: always full width, slid out of view when closed.
  const full = open || mobile
  return (
    <aside className={`sidebar ${open ? "open" : "closed"}${mobile ? " drawer" : ""}`} aria-hidden={mobile && !open}>
      <div className="sidebar-top">
        <button className="icon-btn" onClick={onToggle} title="사이드바" aria-label="사이드바">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
            <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M7.5 3.5v13" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
        {full ? <span className="brand">Agent</span> : null}
      </div>
      <div className="sidebar-body">
        <button className="new-chat" onClick={onNew} title="새 대화">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
            <circle cx="10" cy="10" r="8" fill="currentColor" />
            <path d="M10 6v8M6 10h8" stroke="var(--bg)" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          {full ? <span>새 대화</span> : null}
        </button>
        {full ? props.extra : null}
        {full ? (
          <>
            <div className="search">
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="대화 검색" aria-label="대화 검색" />
            </div>
            <nav className="history">
              {found && searching ? (
                <div className="found-list" aria-label="검색 결과">
                  {found.list.map((item) => (
                    <button key={item.sessionID} className="found" onClick={() => onSelect(item.sessionID, item.messageID)}>
                      <span className="found-title">{item.title || "새 대화"}</span>
                      {item.messageID ? (
                        <small>
                          {item.before}
                          <mark>{item.match}</mark>
                          {item.after}
                        </small>
                      ) : null}
                    </button>
                  ))}
                  {found.failed ? <div className="history-empty">검색하지 못했어요. 잠시 뒤 다시 시도해 주세요.</div> : null}
                  {!found.failed && found.query === wanted && found.list.length === 0 ? (
                    <div className="history-empty">검색 결과가 없습니다</div>
                  ) : null}
                </div>
              ) : null}
              {(found && searching ? [] : groups).map(([label, items]) => (
                <div key={label} className="history-group">
                  <div className="history-label">{label}</div>
                  {items.map((session) => (
                    <Item
                      key={session.id}
                      session={session}
                      active={session.id === current}
                      onSelect={() => onSelect(session.id)}
                      onDelete={() => props.onDelete(session.id)}
                      onRename={(title) => props.onRename(session.id, title)}
                      onExport={() => props.onExport(session.id, session.title ?? "")}
                    />
                  ))}
                </div>
              ))}
              {sessions.length === 0 ? <div className="history-empty">아직 대화가 없습니다</div> : null}
              {sessions.length > 0 && shown.length === 0 && !searching ? <div className="history-empty">검색 결과가 없습니다</div> : null}
            </nav>
          </>
        ) : null}
      </div>
      {props.footer ? <div className="sidebar-footer">{full ? props.footer : null}</div> : null}
    </aside>
  )
}
