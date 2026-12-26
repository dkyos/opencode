import { useState } from "react"
import type { Run } from "../../server/flows"
import { plain } from "../plain"
import { Markdown } from "./Markdown"

/** A result that waits: approve it, say what to change, or refuse it. */
export function WaitCard({ run, from, busy, onDecide }: {
  run: Pick<Run, "name" | "session" | "output" | "steps" | "step">
  /** The agent that asks. */
  from?: string
  busy: boolean
  onDecide: (body: { action: "approve" | "revise" | "stop"; text?: string }) => void
}) {
  const [text, setText] = useState("")
  const [mode, setMode] = useState<"revise" | "stop">()
  const [all, setAll] = useState(false)
  const next = run.steps[run.step + 1]?.text
  return (
    <article className="ask">
      <p className="ask-from">승인 요청{from ? ` · ${from}` : ""}</p>
      <h3>{plain(run.name)}</h3>
      <p className="ask-next">
        <strong>승인하면</strong> {next ? plain(next) : "여기서 끝나요."}
      </p>
      <div className={`ask-output${all ? "" : " cut"}`}>
        <Markdown text={run.output} />
      </div>
      <div className="ask-links">
        <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "접기" : "전체 보기"}
        </button>
        <a className="link" href={`#/s/${run.session}`}>
          작업한 대화 보기
        </a>
      </div>
      {mode ? (
        <form
          className="ask-reply"
          onSubmit={(e) => {
            e.preventDefault()
            onDecide({ action: mode, text })
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={2000}
            autoFocus
            placeholder={mode === "revise" ? "어떻게 고칠까요?" : "거절하는 이유를 적으면 다음에 반영해요 (선택)"}
            aria-label={mode === "revise" ? "고칠 점" : "거절하는 이유"}
          />
          <div className="ask-actions">
            <button type="button" className="btn ghost" onClick={() => setMode(undefined)}>
              취소
            </button>
            <button className="btn primary" disabled={busy || (mode === "revise" && !text.trim())}>
              {mode === "revise" ? "수정 요청 보내기" : "거절하기"}
            </button>
          </div>
        </form>
      ) : (
        <div className="ask-actions">
          <button className="btn ghost" disabled={busy} onClick={() => setMode("stop")}>
            거절
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => setMode("revise")}>
            수정 요청
          </button>
          <button className="btn primary" disabled={busy} onClick={() => onDecide({ action: "approve" })}>
            승인
          </button>
        </div>
      )}
    </article>
  )
}
