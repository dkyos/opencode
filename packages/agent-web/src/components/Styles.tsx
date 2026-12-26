import { useEffect, useState } from "react"
import type { Style, Styles } from "../../server/styles"
import { agentApi } from "../agentApi"
import { errorText } from "../api"
import { FormDialog } from "./FormDialog"

const call = (path = "", method = "GET", body?: object) => agentApi<Styles>(`styles${path}`, method, body)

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
  const valid = Boolean(name.trim() && prompt.trim())
  const save = async (use: boolean) =>
    onSaved(await call(initial.id ? `/${initial.id}` : "", initial.id ? "PATCH" : "POST", { name, prompt, use }))
  return (
    <FormDialog
      title={initial.id ? "스타일 편집" : "새 스타일"}
      changed={name !== initial.name || prompt !== initial.prompt}
      valid={valid}
      onSave={() => save(active)}
      onClose={onClose}
      actions={(run, disabled) => (
        <>
          <button className={`btn ${active ? "primary" : "ghost"}`} disabled={disabled}>
            저장
          </button>
          {active ? null : (
            <button type="button" className="btn primary" disabled={disabled} onClick={() => run(() => save(true))}>
              저장하고 사용
            </button>
          )}
        </>
      )}
    >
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
    </FormDialog>
  )
}
