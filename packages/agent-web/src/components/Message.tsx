import { Fragment, useState } from "react"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageUser,
} from "@opencode/client"
import { Markdown } from "./Markdown"
import { basename, languageOf, useOpenArtifact } from "../artifacts"
import { sourcesOf } from "../sources"
import { splitQuote } from "../quote"
import { share } from "../share"
import { blocksOf, delegated, duration, warningsOf, type Block, type Subagent } from "../turns"
import { AnsweredQuestion } from "./Question"
import { SourcesChip } from "./Sources"
import { SubagentCards } from "./Subagents"

export type MessageActions = {
  /** False while a turn runs: editing or regenerating then would race the agent. */
  enabled: boolean
  onEdit: (message: SessionMessageUser, text: string) => void
  onRetry: (message: SessionMessageAssistant) => void
  /** Continues in a new conversation that holds everything up to this reply. */
  onFork: (message: SessionMessageAssistant) => void
}

const COMPACTION = {
  running: "이전 대화를 요약하는 중",
  completed: "이전 대화를 요약했습니다",
  failed: "이전 대화를 요약하지 못했습니다",
}

/** Everything in a thread that is not a reply. */
export function MessageView({ message, actions }: { message: SessionMessageInfo; actions?: MessageActions }) {
  if (message.type === "user") return <UserMessage message={message} actions={actions} />
  if (message.type === "shell") return <Notice text={`$ ${(message as { command?: string }).command ?? "shell"}`} />
  if (message.type === "compaction") return <Notice text={COMPACTION[message.status]} />
  return null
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

function ShareButton({ text }: { text: string }) {
  const [note, setNote] = useState<string>()
  return (
    <>
      <button
        className="action"
        title="공유"
        aria-label="공유"
        onClick={() =>
          void share(text).then(
            (result) => {
              if (result !== "copied") return
              setNote("복사했어요. 원하는 곳에 붙여 넣으세요.")
              setTimeout(() => setNote(undefined), 2500)
            },
            () => setNote("공유하지 못했어요."),
          )
        }
      >
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
          <path
            d="M8 10V2M5 4.7L8 2l3 2.7M5 7H3.5v6.5h9V7H11"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {note ? (
        <small className="action-note" role="status">
          {note}
        </small>
      ) : null}
    </>
  )
}

function UserMessage({ message, actions }: { message: SessionMessageUser; actions?: MessageActions }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.text)
  const { quote, text } = splitQuote(message.text)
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
        {quote ? <blockquote className="user-quote">{quote}</blockquote> : null}
        {text}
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

const MISSING = "ℹ️ 건강기록과 비교한 결과를 표시하지 못했어요. 복용 전에 약사에게 확인하세요."

/** One reply: the work as a single line that opens, then the text, then one row of actions. */
export function TurnView({
  messages,
  live,
  last,
  actions,
  agents,
}: {
  messages: SessionMessageAssistant[]
  live: boolean
  /** The newest reply of the thread: the only one offering regenerate. */
  last?: boolean
  actions?: MessageActions
  agents?: ReadonlyMap<string, Subagent>
}) {
  const blocks = blocksOf(messages)
  const text = blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n\n").trim()
  const newest = messages[messages.length - 1]!
  const tail = blocks[blocks.length - 1]
  const errors = messages.flatMap((message) => (message.error ? [message.error.message] : []))
  const everyone = [...messages, ...delegated(messages, agents)]
  // Whoever checked the medicine: a subagent's summary can leave its warnings out as well.
  const warnings = warningsOf(everyone)
  const sources = live ? [] : sourcesOf(everyone, text)
  const said = [...warnings.lines, ...(warnings.missing ? [MISSING] : [])]
  // Between calls the newest block is a finished text while the agent goes on.
  const between = tail?.kind === "text" && newest.finish === "tool-calls"
  return (
    <div className="row assistant">
      {blocks.map((block, i) => (
        <Fragment key={block.key}>
          {block.kind === "text" ? (
            <Markdown text={block.text} streaming={live && block === tail && !newest.time.completed} />
          ) : (
            <Work block={block} live={live && block === tail} agents={agents} />
          )}
          {i === 0 && said.length ? (
            <div className="must-say" role="note" aria-label="꼭 확인하세요">
              <strong>꼭 확인하세요</strong>
              {said.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          ) : null}
        </Fragment>
      ))}
      {live && (!tail || between) ? <Thinking /> : null}
      {errors.map((error, i) => (
        <div key={i} className="error-box">
          {error}
        </div>
      ))}
      {sources.length && text ? <SourcesChip sources={sources} /> : null}
      {!live && (text || errors.length) ? (
        <div className="actions">
          {text ? <CopyButton text={[...said, text].join("\n\n")} /> : null}
          {text ? <ShareButton text={[...said, text].join("\n\n")} /> : null}
          {last && actions ? (
            <button
              className="action"
              title={`다시 생성 (${newest.model.id})`}
              aria-label="다시 생성"
              disabled={!actions.enabled}
              onClick={() => actions.onRetry(newest)}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
                <path d="M13 8a5 5 0 11-1.5-3.5M13 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : null}
          {text && actions ? (
            <button
              className="action"
              title="여기서 새 대화로 갈라내기"
              aria-label="여기서 새 대화로 갈라내기"
              disabled={!actions.enabled}
              onClick={() => actions.onFork(newest)}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
                <path
                  d="M8 14V9.5L3.5 5M8 9.5L12.5 5M3.2 8V4.7h3.3M9.5 4.7h3.3V8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** While running: what happens now. Afterwards: how long it took. Opens to the reasoning and every tool call. */
function Work({
  block,
  live,
  agents,
}: {
  block: Extract<Block, { kind: "work" }>
  live: boolean
  agents?: ReadonlyMap<string, Subagent>
}) {
  const [open, setOpen] = useState(false)
  const openArtifact = useOpenArtifact()
  const running = block.parts.findLast(
    (part) => part.type === "tool" && (part.state.status === "running" || part.state.status === "streaming"),
  )
  const newest = block.parts[block.parts.length - 1]
  // Most tools finish at once and the model then reads the result, so that is what the line says most of the time.
  const status =
    running?.type === "tool"
      ? `${toolLabel(running.name)} 중`
      : newest?.type === "tool" && newest.name !== "skill"
        ? `${toolLabel(newest.name)} 결과를 살펴보는 중`
        : "생각 중"
  const tools = block.parts.filter((part) => part.type === "tool")
  const started = new Set(
    tools.flatMap((part) => (part.name === "subagent" && part.state.status === "completed" ? [part.state.metadata?.sessionID] : [])),
  )
  const children = [...started].flatMap((id) => (typeof id === "string" ? (agents?.get(id) ?? []) : []))
  const written = new Set(
    block.parts.flatMap((part) =>
      part.type === "tool" && part.name !== "read" && part.state.status === "completed" ? (toolPath(part) ?? []) : [],
    ),
  )
  return (
    <div className="work">
      <button className="work-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={live ? "shimmer" : ""} role={live ? "status" : undefined}>
          {live ? status : `${duration(block.ended - block.started)} 동안 생각함`}
        </span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className="work-steps">
          {block.parts.map((part, i) =>
            part.type === "reasoning" ? (
              <Markdown key={i} text={part.text} />
            ) : (
              <ToolStep key={part.id || i} tool={part} />
            ),
          )}
        </div>
      ) : null}
      {tools.map((part) => (part.name === "question" ? <AnsweredQuestion key={part.id} tool={part} /> : null))}
      {children.length ? <SubagentCards agents={children} all={agents} /> : null}
      {written.size ? (
        <div className="work-files">
          {[...written].map((path) => (
            <button
              key={path}
              className="tool-open"
              onClick={() => openArtifact({ id: `file:${path}`, title: basename(path), path, language: languageOf(path) })}
            >
              {basename(path)} 열기
            </button>
          ))}
        </div>
      ) : null}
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
  subagent: "서브에이전트 실행",
  question: "질문",
  execute: "스크립트 실행",
  todowrite: "할 일 정리",
  skill: "지침 확인",
  pharm_search: "약 검색",
  pharm_info: "약 정보 확인",
  pharm_check: "함께 먹는 약 확인",
  pharm_health_get: "건강기록 확인",
  pharm_health_save: "건강기록 저장",
  pharm_health_person: "건강기록 저장",
  pharm_health_delete: "건강기록 삭제",
}

export const toolLabel = (name: string) => TOOL_LABELS[name] ?? `${name.replace(/_/g, " ")} 실행`

export function toolSummary(tool: SessionMessageAssistantTool): string {
  const input = tool.state.status === "streaming" ? {} : (tool.state.input as Record<string, unknown>)
  const pick = ["command", "filePath", "path", "pattern", "url", "query", "name", "description"]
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

function ToolStep({ tool }: { tool: SessionMessageAssistantTool }) {
  const [open, setOpen] = useState(false)
  const status = tool.state.status
  const summary = toolSummary(tool)
  const output = open ? toolOutput(tool) : ""
  return (
    <div className="tool">
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`dot ${status}`} />
        <span className="tool-name">{toolLabel(tool.name)}</span>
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
    <div className="shimmer" role="status">
      생각 중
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
