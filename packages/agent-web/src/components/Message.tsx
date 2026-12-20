import { useState } from "react"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageUser,
} from "@opencode/client"
import { Markdown } from "./Markdown"
import { basename, languageOf, useOpenArtifact } from "../artifacts"

export type MessageActions = {
  /** False while a turn runs: editing or regenerating then would race the agent. */
  enabled: boolean
  onEdit: (message: SessionMessageUser, text: string) => void
  onRetry: (message: SessionMessageAssistant) => void
}

type Props = {
  message: SessionMessageInfo
  live: boolean
  /** The last assistant message of the thread: the only one offering regenerate. */
  last?: boolean
  actions?: MessageActions
}

export function MessageView({ message, live, last, actions }: Props) {
  if (message.type === "user") return <UserMessage message={message} actions={actions} />
  if (message.type === "assistant") return <AssistantMessage message={message} live={live} last={last} actions={actions} />
  if (message.type === "shell") return <Notice text={`$ ${(message as { command?: string }).command ?? "shell"}`} />
  if (message.type === "compaction") return <Notice text="이전 대화를 요약했습니다" />
  return null
}

export function assistantText(message: SessionMessageAssistant): string {
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => (part as { text: string }).text)
    .join("\n\n")
    .trim()
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="action"
      title="복사"
      aria-label="복사"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        })
      }}
    >
      {done ? (
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
          <rect x="5" y="5" width="8.5" height="8.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M10.5 3.5A1.5 1.5 0 009 2.5H4A1.5 1.5 0 002.5 4v5A1.5 1.5 0 003.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      )}
    </button>
  )
}

function UserMessage({ message, actions }: { message: SessionMessageUser; actions?: MessageActions }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.text)
  const images = (message.files ?? []).filter((file) => file.mime.startsWith("image/"))
  const others = (message.files ?? []).filter((file) => !file.mime.startsWith("image/"))

  if (editing)
    return (
      <div className="row user">
        <div className="edit-box">
          <textarea
            value={draft}
            autoFocus
            rows={Math.min(10, Math.max(2, draft.split("\n").length))}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="edit-actions">
            <span className="edit-hint">이 메시지부터 다시 대화합니다</span>
            <button className="btn ghost" onClick={() => setEditing(false)}>
              취소
            </button>
            <button
              className="btn primary"
              disabled={!draft.trim() || !actions?.enabled}
              onClick={() => {
                setEditing(false)
                actions?.onEdit(message, draft.trim())
              }}
            >
              보내기
            </button>
          </div>
        </div>
      </div>
    )

  return (
    <div className="row user">
      {images.length ? (
        <div className="user-images">
          {images.map((file, i) => (
            <img key={i} src={`data:${file.mime};base64,${file.data}`} alt={file.name ?? "첨부 이미지"} />
          ))}
        </div>
      ) : null}
      <div className="bubble">
        {message.text}
        {others.length ? (
          <div className="attachments">
            {others.map((file, i) => (
              <span key={i} className="chip">
                {file.name ?? file.mime}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div className="actions user-actions">
        <CopyButton text={message.text} />
        {actions ? (
          <button
            className="action"
            title="수정"
            aria-label="수정"
            disabled={!actions.enabled}
            onClick={() => {
              setDraft(message.text)
              setEditing(true)
            }}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
              <path d="M10.5 3l2.5 2.5L6 12.5H3.5V10z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
      </div>
    </div>
  )
}

function AssistantMessage({
  message,
  live,
  last,
  actions,
}: {
  message: SessionMessageAssistant
  live: boolean
  last?: boolean
  actions?: MessageActions
}) {
  const empty = message.content.length === 0
  const text = assistantText(message)
  const done = !live && Boolean(message.time.completed || message.error)
  return (
    <div className="row assistant">
      {message.content.map((part, i) => {
        if (part.type === "text") return part.text ? <Markdown key={i} text={part.text} /> : null
        if (part.type === "reasoning") return <Reasoning key={i} text={part.text} />
        return <ToolCard key={part.id || i} tool={part} />
      })}
      {empty && live ? <Thinking /> : null}
      {message.error ? <div className="error-box">{message.error.message}</div> : null}
      {done ? (
        <div className="actions">
          {text ? <CopyButton text={text} /> : null}
          {last && actions ? (
            <button
              className="action"
              title="다시 생성"
              aria-label="다시 생성"
              disabled={!actions.enabled}
              onClick={() => actions.onRetry(message)}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
                <path d="M13 8a5 5 0 11-1.5-3.5M13 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : null}
          <span className="action-model">{message.model.id}</span>
        </div>
      ) : null}
    </div>
  )
}

function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div className={`reasoning ${open ? "open" : ""}`}>
      <button className="disclosure" onClick={() => setOpen(!open)}>
        <Chevron open={open} /> 생각 과정
      </button>
      {open ? <div className="reasoning-body">{text}</div> : null}
    </div>
  )
}

const TOOL_LABELS: Record<string, string> = {
  bash: "명령 실행",
  shell: "명령 실행",
  read: "파일 읽기",
  write: "파일 쓰기",
  edit: "파일 수정",
  apply_patch: "패치 적용",
  glob: "파일 찾기",
  grep: "검색",
  list: "목록 보기",
  webfetch: "웹 페이지 읽기",
  websearch: "웹 검색",
  task: "하위 작업",
  todowrite: "할 일 정리",
}

function toolSummary(tool: SessionMessageAssistantTool): string {
  const input = tool.state.status === "streaming" ? {} : (tool.state.input as Record<string, unknown>)
  const pick = ["command", "filePath", "path", "pattern", "url", "query", "description"]
  for (const key of pick) {
    const value = input[key]
    if (typeof value === "string" && value) return value.length > 90 ? value.slice(0, 90) + "…" : value
  }
  return ""
}

function toolOutput(tool: SessionMessageAssistantTool): string {
  const state = tool.state
  if (state.status === "error") return state.error.message
  if (state.status !== "completed") return ""
  return state.content
    .map((c) => ((c as { type: string }).type === "text" ? (c as { text: string }).text : `[${(c as { type: string }).type}]`))
    .join("\n")
}

const FILE_TOOLS = new Set(["write", "edit", "apply_patch", "patch", "read"])

function toolPath(tool: SessionMessageAssistantTool): string | undefined {
  if (!FILE_TOOLS.has(tool.name) || tool.state.status === "streaming") return undefined
  const input = tool.state.input as Record<string, unknown>
  const path = input.path ?? input.filePath
  return typeof path === "string" && path ? path : undefined
}

function ToolCard({ tool }: { tool: SessionMessageAssistantTool }) {
  const [open, setOpen] = useState(false)
  const openArtifact = useOpenArtifact()
  const path = tool.state.status === "completed" ? toolPath(tool) : undefined
  const status = tool.state.status
  const label = TOOL_LABELS[tool.name] ?? tool.name
  const summary = toolSummary(tool)
  const output = open ? toolOutput(tool) : ""
  return (
    <div className={`tool ${status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className={`dot ${status}`} />
        <span className="tool-name">{label}</span>
        {summary ? <span className="tool-summary">{summary}</span> : null}
        <Chevron open={open} />
      </button>
      {path ? (
        <button
          className="tool-open"
          onClick={() => openArtifact({ id: `file:${path}`, title: basename(path), path, language: languageOf(path) })}
        >
          {basename(path)} 열기
        </button>
      ) : null}
      {open ? (
        <div className="tool-body">
          {status !== "streaming" ? (
            <pre className="tool-input">{JSON.stringify(tool.state.input, null, 2)}</pre>
          ) : null}
          {output ? <pre className="tool-output">{output.length > 20_000 ? output.slice(0, 20_000) + "\n…" : output}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

function Notice({ text }: { text: string }) {
  return <div className="notice">{text}</div>
}

export function Thinking() {
  return (
    <div className="thinking" aria-label="응답 중">
      <span />
      <span />
      <span />
    </div>
  )
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`chevron ${open ? "open" : ""}`} width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}
