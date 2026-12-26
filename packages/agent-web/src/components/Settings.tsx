import { useEffect, useState } from "react"
import { FONTS, applySettings, type Settings as Prefs, type TextSize, type Theme } from "../settings"
import { siteConfig, type SiteConfig } from "../store"
import { ChatSettings } from "./Chats"
import { ConnectorSettings } from "./Connectors"
import { NotificationSettings } from "./Notifications"

const SIZES: { value: TextSize; label: string }[] = [
  { value: "sm", label: "작게" },
  { value: "md", label: "보통" },
  { value: "lg", label: "크게" },
]
const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "시스템" },
  { value: "light", label: "라이트" },
  { value: "dark", label: "다크" },
]

const TABS = { general: "일반", chats: "대화", prices: "가격", connectors: "커넥터" }
type Tab = keyof typeof TABS

export function Settings({ prefs, onChange, onClose, prices, onOpenChat, onChatsChanged, initialTab = "general" }: {
  prefs: Prefs
  onChange: (prefs: Prefs) => void
  onClose: () => void
  prices: React.ReactNode
  onOpenChat: (id: string) => void
  onChatsChanged: (gone: string[]) => void
  initialTab?: Tab
}) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const set = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch }
    applySettings(next)
    onChange(next)
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings" role="dialog" aria-label="설정">
        <header className="modal-head">
          <h2>설정</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <nav className="settings-tabs" role="tablist">
          {(Object.keys(TABS) as Tab[]).map((key) => (
            <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
              {TABS[key]}
            </button>
          ))}
        </nav>
        {tab === "general" ? (
          <div className="settings-section">
            <Account />
            <h3>답변 글꼴</h3>
            <div className="font-options" role="radiogroup" aria-label="답변 글꼴">
              {FONTS.map((font) => (
                <button
                  key={font.value}
                  role="radio"
                  aria-checked={prefs.font === font.value}
                  className={`font-option${prefs.font === font.value ? " on" : ""}`}
                  onClick={() => set({ font: font.value })}
                >
                  <span className="font-sample" style={{ fontFamily: font.family }}>
                    Aa 가나
                  </span>
                  <span className="font-name">{font.name}</span>
                  <small>{font.note}</small>
                </button>
              ))}
            </div>
            <h3>글자 크기</h3>
            <div className="segmented wide" role="radiogroup" aria-label="글자 크기">
              {SIZES.map((size) => (
                <button key={size.value} role="radio" aria-checked={prefs.size === size.value} className={prefs.size === size.value ? "on" : ""} onClick={() => set({ size: size.value })}>
                  {size.label}
                </button>
              ))}
            </div>
            <h3>테마</h3>
            <div className="segmented wide" role="radiogroup" aria-label="테마">
              {THEMES.map((theme) => (
                <button key={theme.value} role="radio" aria-checked={prefs.theme === theme.value} className={prefs.theme === theme.value ? "on" : ""} onClick={() => set({ theme: theme.value })}>
                  {theme.label}
                </button>
              ))}
            </div>
            <p className="modal-note">이 브라우저에만 저장됩니다.</p>
            <NotificationSettings />
          </div>
        ) : null}
        {tab === "chats" ? <ChatSettings onOpen={onOpenChat} onChanged={onChatsChanged} /> : null}
        {tab === "prices" ? prices : null}
        {tab === "connectors" ? <ConnectorSettings /> : null}
      </div>
    </div>
  )
}

/** Who is signed in, where the app is for many people. */
function Account() {
  const [user, setUser] = useState<SiteConfig["user"]>()
  const [usage, setUsage] = useState<{ day: number; month: number; limits: { day: number; month: number } }>()
  useEffect(() => {
    if (user) void fetch("/agent-api/usage").then((res) => (res.ok ? res.json() : undefined)).then(setUsage, () => {})
  }, [user])
  useEffect(() => void siteConfig().then((site) => setUser(site.user), () => {}), [])
  if (!user) return null
  return (
    <>
      <h3>계정</h3>
      <p className="account">
        {user.email}
        {user.members ? (
          <a className="link" href={user.members} target="_blank" rel="noreferrer">
            관리자 화면
          </a>
        ) : null}
      </p>
      {usage ? (
        <p className="modal-note">
          모델 사용: 오늘 {dollars(usage.day)} / {dollars(usage.limits.day)}, 이번 달 {dollars(usage.month)} / {dollars(usage.limits.month)}
        </p>
      ) : null}
    </>
  )
}
const dollars = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
