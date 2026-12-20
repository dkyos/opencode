import { useEffect, useRef, useState } from "react"
import type { ModelInfo, ModelRef } from "@opencode/client"

type Props = {
  busy: boolean
  disabled?: boolean
  models: ModelInfo[]
  model?: ModelRef
  onModel: (model: ModelRef) => void
  onSend: (text: string) => Promise<void> | void
  onStop: () => void
  placeholder?: string
  autoFocus?: boolean
}

const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches

export function Composer({ busy, disabled, models, model, onModel, onSend, onStop, placeholder, autoFocus }: Props) {
  const [text, setText] = useState("")
  const area = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = Math.min(el.scrollHeight, 320) + "px"
  }, [text])

  useEffect(() => {
    if (autoFocus) area.current?.focus()
  }, [autoFocus])

  async function submit() {
    const value = text.trim()
    if (!value || busy || disabled) return
    setText("")
    await onSend(value)
  }

  const key = model ? `${model.providerID}/${model.id}` : ""
  return (
    <div className="composer">
      <textarea
        ref={area}
        rows={1}
        value={text}
        placeholder={placeholder ?? "무엇이든 맡겨 보세요"}
        enterKeyHint={touch ? "enter" : "send"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      <div className="composer-bar">
        <select
          className="model-select"
          value={key}
          onChange={(e) => {
            const found = models.find((m) => `${m.providerID}/${m.id}` === e.target.value)
            if (found) onModel({ id: found.id, providerID: found.providerID })
          }}
          title="모델"
        >
          {models.length === 0 ? <option value="">모델 없음 (API 키 필요)</option> : null}
          {models.map((m) => (
            <option key={`${m.providerID}/${m.id}`} value={`${m.providerID}/${m.id}`}>
              {m.name}
            </option>
          ))}
        </select>
        {busy ? (
          <button className="send stop" onClick={onStop} title="중지" aria-label="중지">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor" />
            </svg>
          </button>
        ) : (
          <button className="send" onClick={() => void submit()} disabled={!text.trim() || disabled} title="보내기" aria-label="보내기">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
    </div>
  )
}
