import { useState } from "react"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageUser,
} from "@opencode/client"
import { Markdown } from "./Markdown"

export function MessageView({ message, live }: { message: SessionMessageInfo; live: boolean }) {
  if (message.type === "user") return <UserMessage message={message} />
  if (message.type === "assistant") return <AssistantMessage message={message} live={live} />
  if (message.type === "shell") return <Notice text={`$ ${(message as { command?: string }).command ?? "shell"}`} />
  if (message.type === "compaction") return <Notice text="이전 대화를 요약했습니다" />
  return null
}

function UserMessage({ message }: { message: SessionMessageUser }) {
  return (
    <div className="row user">
      <div className="bubble">
        {message.text}
        {message.files?.length ? (
          <div className="attachments">
            {message.files.map((file, i) => (
              <span key={i} className="chip">
                {file.name ?? file.mime}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function AssistantMessage({ message, live }: { message: SessionMessageAssistant; live: boolean }) {
  const empty = message.content.length === 0
  return (
    <div className="row assistant">
      {message.content.map((part, i) => {
        if (part.type === "text") return part.text ? <Markdown key={i} text={part.text} /> : null
        if (part.type === "reasoning") return <Reasoning key={i} text={part.text} />
        return <ToolCard key={part.id || i} tool={part} />
      })}
      {empty && live ? <Thinking /> : null}
      {message.error ? <div className="error-box">{message.error.message}</div> : null}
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

function ToolCard({ tool }: { tool: SessionMessageAssistantTool }) {
  const [open, setOpen] = useState(false)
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
