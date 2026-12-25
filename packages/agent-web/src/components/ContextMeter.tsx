import { useEffect, useRef, useState } from "react"
import { client, errorText } from "../api"

type Usage = { used: number; limit: number }

/** How full the model's memory of this conversation is, with a way to summarize it. */
export function ContextMeter({ sessionID, busy, onBusy }: { sessionID: string; busy: boolean; onBusy: (busy: boolean) => void }) {
  const [usage, setUsage] = useState<Usage>()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (busy) return
    let stopped = false
    client.experimental.session.contextUsage({ sessionID, topItems: 1 }).then(
      ({ window }) => !stopped && setUsage({ used: window.measured, limit: window.limit }),
      () => !stopped && setUsage(undefined),
    )
    return () => {
      stopped = true
    }
  }, [sessionID, busy])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", close)
    return () => document.removeEventListener("mousedown", close)
  }, [open])

  if (!usage?.limit || !usage.used) return null
  const share = Math.min(1, usage.used / usage.limit)
  const percent = share < 0.01 ? "1% 미만" : `${Math.round(share * 100)}%`
  return (
    <div className="meter" ref={ref} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <button
        className="icon-btn"
        aria-expanded={open}
        aria-label={`대화 길이 ${percent}`}
        title={`대화 길이 ${percent}`}
        onClick={() => setOpen(!open)}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
          <circle cx="10" cy="10" r="7" fill="none" stroke="var(--border-strong)" strokeWidth="2.4" />
          <circle
            cx="10"
            cy="10"
            r="7"
            fill="none"
            stroke={share > 0.8 ? "var(--warn)" : "currentColor"}
            strokeWidth="2.4"
            strokeDasharray={`${Math.max(1.5, share * 44)} 44`}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </button>
      {open ? (
        <div className="menu meter-menu">
          <strong>대화 길이 {percent}</strong>
          <p>
            {usage.used.toLocaleString()} / {usage.limit.toLocaleString()} 토큰
          </p>
          <p>요약하면 AI가 앞부분을 줄인 내용으로 기억해서, 긴 대화의 답변이 가벼워져요. 화면의 대화는 그대로 남아요.</p>
          {error ? <div className="error-box">{error}</div> : null}
          <button
            className="btn ghost"
            disabled={busy}
            onClick={() => {
              // Before the request: a short conversation is summarized before its response is back.
              onBusy(true)
              setError(undefined)
              client.session.compact({ sessionID }).then(
                () => setOpen(false),
                (err) => (setError(errorText(err)), onBusy(false)),
              )
            }}
          >
            지금 요약하기
          </button>
        </div>
      ) : null}
    </div>
  )
}
