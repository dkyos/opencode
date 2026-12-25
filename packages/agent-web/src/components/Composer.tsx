import { useEffect, useRef, useState } from "react"
import type { ModelInfo, ModelRef } from "@opencode/client"
import { withQuote } from "../quote"
import { Mic } from "./Mic"

/** A file picked, pasted or dropped into the composer, sent to the server as a data URL. */
export type Attachment = { id: string; name: string; mime: string; uri: string; size: number }

/** The server rejects attachments over 20 MiB. */
const MAX_BYTES = 20 * 1024 * 1024

const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches

export type Unsent = { text: string; files: Attachment[] }

type Props = {
  busy: boolean
  disabled?: boolean
  models: ModelInfo[]
  model?: ModelRef
  onModel: (model: ModelRef) => void
  /** `later`: read after the reply being written instead of at its next step. */
  onSend: (text: string, files: Attachment[], later?: boolean) => Promise<void> | void
  /** A message that could not be sent, put back unless something new was written. */
  unsent?: Unsent
  onStop: () => void
  placeholder?: string
  autoFocus?: boolean
  tools?: React.ReactNode
  /** Part of a reply the next message is about. */
  quote?: string
  onQuoteDone?: () => void
  /** Turns speech into text; without one there is no microphone. */
  voice?: ModelRef
}

function readFile(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve({
        id: crypto.randomUUID(),
        name: file.name || "붙여넣은 파일",
        mime: file.type || "application/octet-stream",
        uri: String(reader.result),
        size: file.size,
      })
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function Composer({ busy, disabled, models, model, onModel, onSend, onStop, placeholder, autoFocus, tools, unsent, quote, onQuoteDone, voice }: Props) {
  const [text, setText] = useState("")
  const [files, setFiles] = useState<Attachment[]>([])
  const [notice, setNotice] = useState<string>()
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    if (!unsent) return
    setText((now) => now || unsent.text)
    setFiles((now) => (now.length ? now : unsent.files))
  }, [unsent])
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (quote) area.current?.focus()
  }, [quote])
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = Math.min(el.scrollHeight, 320) + "px"
  }, [text])

  useEffect(() => {
    if (autoFocus) area.current?.focus()
  }, [autoFocus])

  async function add(list: FileList | File[]) {
    const items = Array.from(list)
    const tooBig = items.filter((file) => file.size > MAX_BYTES)
    setNotice(tooBig.length ? `20MB를 넘는 파일은 첨부할 수 없습니다: ${tooBig.map((f) => f.name).join(", ")}` : undefined)
    const read = await Promise.all(items.filter((file) => file.size <= MAX_BYTES).map(readFile))
    setFiles((prev) => [...prev, ...read])
  }

  async function submit(later = false) {
    const value = text.trim()
    if ((!value && files.length === 0) || disabled) return
    const sending = files
    setText("")
    setFiles([])
    setNotice(undefined)
    onQuoteDone?.()
    await onSend(quote ? withQuote(quote, value) : value, sending, later)
  }

  const key = model ? `${model.providerID}/${model.id}` : ""
  const canSend = (text.trim().length > 0 || files.length > 0) && !disabled
  return (
    <div
      className={`composer${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDragging(false)
        void add(e.dataTransfer.files)
      }}
    >
      {quote ? (
        <div className="composer-quote">
          <span>{quote}</span>
          <button className="icon-btn" onClick={onQuoteDone} title="인용 취소" aria-label="인용 취소">
            ×
          </button>
        </div>
      ) : null}
      {files.length ? (
        <div className="composer-files">
          {files.map((file) => (
            <div key={file.id} className="file-card" title={file.name}>
              {file.mime.startsWith("image/") ? (
                <img src={file.uri} alt="" />
              ) : (
                <span className="file-ext">{file.name.split(".").pop()?.slice(0, 4).toUpperCase() || "FILE"}</span>
              )}
              <span className="file-meta">
                <span className="file-name">{file.name}</span>
                <span className="file-size">{formatSize(file.size)}</span>
              </span>
              <button
                className="file-remove"
                onClick={() => setFiles((prev) => prev.filter((f) => f.id !== file.id))}
                aria-label="첨부 제거"
                title="첨부 제거"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <textarea
        ref={area}
        rows={1}
        value={text}
        placeholder={busy ? "보내면 지금 하는 작업에 바로 반영돼요" : (placeholder ?? "무엇이든 맡겨 보세요")}
        enterKeyHint={touch ? "enter" : "send"}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void add(e.clipboardData.files)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      {notice ? <div className="composer-notice">{notice}</div> : null}
      <div className="composer-bar">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void add(e.target.files)
            e.target.value = ""
          }}
        />
        <button className="icon-btn" onClick={() => picker.current?.click()} title="파일 첨부" aria-label="파일 첨부">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
            <path
              d="M15.5 9.5l-5.8 5.8a3.5 3.5 0 01-5-5L10.6 4.4a2.3 2.3 0 013.3 3.3L8 13.6a1.2 1.2 0 01-1.7-1.7l5.4-5.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {tools}
        <span className="spacer" />
        <select
          className="model-select"
          value={key}
          onChange={(e) => {
            const found = models.find((m) => `${m.providerID}/${m.id}` === e.target.value)
            if (found) onModel({ id: found.id, providerID: found.providerID })
          }}
          title="모델"
        >
          {models.length === 0 ? <option value="">모델 없음</option> : null}
          {models.map((m) => (
            <option key={`${m.providerID}/${m.id}`} value={`${m.providerID}/${m.id}`}>
              {m.name}
            </option>
          ))}
        </select>
        {voice ? (
          <Mic
            model={voice}
            onNotice={setNotice}
            onText={(words) => {
              setText((now) => (now.trim() ? `${now.trimEnd()} ${words}` : words))
              area.current?.focus()
            }}
          />
        ) : null}
        {busy ? (
          <button className="send stop" onClick={onStop} title="중지" aria-label="중지">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor" />
            </svg>
          </button>
        ) : null}
        {busy && canSend ? (
          <button className="btn ghost later" onClick={() => void submit(true)} title="지금 답변이 끝난 뒤에 읽어요">
            끝난 뒤
          </button>
        ) : null}
        {!busy || canSend ? (
          <button className="send" onClick={() => void submit()} disabled={!canSend} title={busy ? "지금 작업에 반영하기" : "보내기"} aria-label="보내기">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
      </div>
    </div>
  )
}
