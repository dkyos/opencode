import { useEffect, useState } from "react"
import type { Style, Styles } from "../../server/styles"
import { errorText } from "../api"

const API = "/agent-api/styles"

async function call(path = "", method = "GET", body?: object): Promise<Styles> {
  const res = await fetch(API + path, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  })
  const data = (await res.json().catch(() => ({}))) as Styles & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

type Draft = { id?: string; name: string; prompt: string }

/** The prompts that say how replies are written: pick one, or write your own. */
export function StylePage() {
  const [data, setData] = useState<Styles>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft>()

  async function run(action: () => Promise<Styles>) {
    setBusy(true)
    setError(undefined)
    try {
      setData(await action())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run(() => call()), [])

  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>답변 스타일</h1>
          <button className="btn primary" disabled={!data} onClick={() => setDraft({ name: "", prompt: "" })}>
            + 새 스타일
          </button>
        </header>
        <p className="modal-note">
          고른 스타일은 모든 대화의 다음 답변부터 적용돼요. 프로젝트 지침이나 대화에서 직접 한 요청이 스타일보다 먼저예요.
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        {!data && !error ? <p className="page-empty">불러오는 중…</p> : null}
        <div className="project-grid">
          {data?.styles.map((style) => (
            <StyleCard
              key={style.id}
              style={style}
              active={style.id === data.active}
              busy={busy}
              onUse={() => void run(() => call("/active", "POST", { id: style.id }))}
              onEdit={() => setDraft(style)}
              onCopy={() => setDraft({ name: `${style.name} 사본`.slice(0, 40), prompt: style.prompt })}
              onDelete={() => {
                if (confirm(`'${style.name}' 스타일을 삭제할까요?`)) void run(() => call(`/${style.id}`, "DELETE"))
              }}
            />
          ))}
        </div>
        {data ? (
          <details className="style-fixed">
            <summary>스타일과 상관없이 항상 전달되는 지침</summary>
            <pre>{data.fixed}</pre>
          </details>
        ) : null}
      </div>
      {draft ? (
        <StyleDialog
          initial={draft}
          active={draft.id !== undefined && draft.id === data?.active}
          onSaved={(next) => {
            setData(next)
            setDraft(undefined)
          }}
          onClose={() => setDraft(undefined)}
        />
      ) : null}
    </section>
  )
}

function StyleCard({ style, active, busy, onUse, onEdit, onCopy, onDelete }: {
  style: Style
  active: boolean
  busy: boolean
  onUse: () => void
  onEdit: () => void
  onCopy: () => void
  onDelete: () => void
}) {
  return (
    <article className={`project-card style-card${active ? " on" : ""}`}>
      <header>
        <span className="project-name">{style.name}</span>
        {style.builtin ? <small>기본 제공</small> : null}
      </header>
      <p className="style-prompt">{style.prompt}</p>
      <footer>
        {active ? (
          <span className="style-active">✓ 사용 중</span>
        ) : (
          <button className="btn primary" disabled={busy} onClick={onUse}>
            사용
          </button>
        )}
        <span className="spacer" />
        {style.builtin ? null : (
          <button className="btn ghost" disabled={busy} onClick={onEdit}>
            편집
          </button>
        )}
        <button className="btn ghost" disabled={busy} onClick={onCopy}>
          복제
        </button>
        {style.builtin ? null : (
          <button className="btn ghost danger" disabled={busy} onClick={onDelete}>
            삭제
          </button>
        )}
      </footer>
    </article>
  )
}

function StyleDialog({ initial, active, onSaved, onClose }: {
  initial: Draft
  /** Already in use: saving is enough to apply it. */
  active: boolean
  onSaved: (styles: Styles) => void
  onClose: () => void
}) {
  const [name, setName] = useState(initial.name)
  const [prompt, setPrompt] = useState(initial.prompt)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const valid = Boolean(name.trim() && prompt.trim())
  const close = () => {
    if ((name === initial.name && prompt === initial.prompt) || confirm("저장하지 않은 내용이 사라져요. 닫을까요?")) onClose()
  }
  async function save(use: boolean) {
    if (!valid || busy) return
    setBusy(true)
    setError(undefined)
    try {
      onSaved(await call(initial.id ? `/${initial.id}` : "", initial.id ? "PATCH" : "POST", { name, prompt, use }))
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  const title = initial.id ? "스타일 편집" : "새 스타일"
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={(e) => e.key === "Escape" && !e.nativeEvent.isComposing && close()}
    >
      <form
        className="modal connector-form"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault()
          void save(active)
        }}
      >
        <header className="modal-head">
          <h2>{title}</h2>
        </header>
        <label>
          이름
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 친구처럼" autoFocus maxLength={40} />
        </label>
        <label>
          프롬프트
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={12}
            maxLength={8000}
            placeholder={"말투, 길이, 형식 등을 적어 주세요.\n예: 반말로 짧게 답하고, 비교할 때는 표를 써 줘."}
          />
          <small className="style-count">{prompt.length.toLocaleString("ko-KR")} / 8,000자</small>
        </label>
        {error ? <div className="error-box">{error}</div> : null}
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            취소
          </button>
          <button className={`btn ${active ? "primary" : "ghost"}`} disabled={!valid || busy}>
            저장
          </button>
          {active ? null : (
            <button type="button" className="btn primary" disabled={!valid || busy} onClick={() => void save(true)}>
              저장하고 사용
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
