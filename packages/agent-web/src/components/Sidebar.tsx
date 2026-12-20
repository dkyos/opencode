import type { SessionInfo } from "@opencode/client"

type Props = {
  open: boolean
  mobile: boolean
  sessions: SessionInfo[]
  current?: string
  onSelect: (id: string) => void
  onNew: () => void
  onToggle: () => void
  onDelete: (id: string) => void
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

export function Sidebar({ open, mobile, sessions, current, onSelect, onNew, onToggle, onDelete }: Props) {
  const groups: Array<[string, SessionInfo[]]> = []
  for (const session of sessions) {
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
      <button className="new-chat" onClick={onNew} title="새 대화">
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
          <circle cx="10" cy="10" r="8" fill="currentColor" />
          <path d="M10 6v8M6 10h8" stroke="var(--bg)" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        {full ? <span>새 대화</span> : null}
      </button>
      {full ? (
        <nav className="history">
          {groups.map(([label, items]) => (
            <div key={label} className="history-group">
              <div className="history-label">{label}</div>
              {items.map((session) => (
                <div key={session.id} className={`history-item ${session.id === current ? "active" : ""}`}>
                  <button className="history-title" onClick={() => onSelect(session.id)} title={session.title}>
                    {session.title || "새 대화"}
                  </button>
                  <button
                    className="history-delete"
                    title="삭제"
                    aria-label="삭제"
                    onClick={() => {
                      if (confirm("이 대화를 삭제할까요?")) onDelete(session.id)
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ))}
          {sessions.length === 0 ? <div className="history-empty">아직 대화가 없습니다</div> : null}
        </nav>
      ) : null}
    </aside>
  )
}
