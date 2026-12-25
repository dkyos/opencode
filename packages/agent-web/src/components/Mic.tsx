import { useEffect, useRef, useState } from "react"
import type { ModelRef } from "@opencode/client"
import { errorText } from "../api"
import { MAX_SECONDS, record, transcribe, type Recording } from "../dictation"

/** Speaks a message instead of typing it. The words land in the composer to be checked, never straight in the chat. */
export function Mic({ model, onText, onNotice }: { model: ModelRef; onText: (text: string) => void; onNotice: (text?: string) => void }) {
  const [state, setState] = useState<"idle" | "asking" | "recording" | "writing">("idle")
  const [seconds, setSeconds] = useState(0)
  const recording = useRef<Recording>(undefined)
  const gone = useRef(false)

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      recording.current?.cancel()
    }
  }, [])
  useEffect(() => {
    if (state !== "recording") return
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250)
    return () => clearInterval(timer)
  }, [state])
  useEffect(() => {
    if (state === "recording" && seconds >= MAX_SECONDS) void finish()
  }, [state, seconds])

  async function start() {
    onNotice(undefined)
    setSeconds(0)
    setState("asking")
    try {
      const started = await record()
      if (gone.current) return started.cancel()
      recording.current = started
      setState("recording")
    } catch (err) {
      setState("idle")
      const name = err instanceof DOMException ? err.name : ""
      onNotice(
        name === "NotAllowedError"
          ? "마이크를 쓸 수 없어요. 브라우저의 사이트 설정에서 마이크를 허용해 주세요."
          : name === "NotFoundError"
            ? "연결된 마이크가 없어요."
            : `녹음을 시작하지 못했어요. ${errorText(err)}`,
      )
    }
  }

  async function finish() {
    const current = recording.current
    if (!current) return
    recording.current = undefined
    setState("writing")
    try {
      const text = await transcribe(await current.stop(), model)
      if (gone.current) return
      if (text) onText(text)
      else onNotice("말소리가 들리지 않았어요. 다시 말해 주세요.")
    } catch (err) {
      if (!gone.current) onNotice(`음성을 글로 바꾸지 못했어요. ${errorText(err)}`)
    }
    if (!gone.current) setState("idle")
  }

  if (state === "recording")
    return (
      <span className="mic-bar" role="status">
        <span className="mic-dot" aria-hidden />
        <span className="mic-time">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</span>
        <button
          className="btn ghost"
          onClick={() => {
            recording.current?.cancel()
            recording.current = undefined
            setState("idle")
          }}
        >
          취소
        </button>
        <button className="btn primary" onClick={() => void finish()}>
          완료
        </button>
      </span>
    )
  return (
    <button
      className="icon-btn mic"
      disabled={state !== "idle"}
      onClick={() => void start()}
      title={state === "writing" ? "글로 바꾸는 중" : "음성 입력"}
      aria-label={state === "writing" ? "글로 바꾸는 중" : "음성 입력"}
    >
      {state === "writing" ? (
        <span className="mic-spinner" aria-hidden />
      ) : (
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
          <rect x="7.3" y="2.5" width="5.4" height="9.5" rx="2.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M4.5 9.5a5.5 5.5 0 0011 0M10 15v2.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )}
    </button>
  )
}
