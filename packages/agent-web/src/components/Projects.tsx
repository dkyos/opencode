import { useRef, useState, type ReactNode } from "react"
import type { SessionInfo } from "@opencode/client"
import { errorText } from "../api"
import { projectsApi, type Project } from "../projects"

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatDate(ms: number) {
  return new Date(ms).toLocaleDateString("ko-KR", { month: "short", day: "numeric" })
}

/** Name and description form, for creating a project or editing its details. */
function DetailsDialog({ title, initial, submit, onClose }: {
  title: string
  initial?: { name: string; description: string }
  submit: (input: { name: string; description: string }) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(initial?.name ?? "")
  const [description, setDescription] = useState(initial?.description ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal connector-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          setBusy(true)
          submit({ name: name.trim(), description: description.trim() })
            .then(onClose)
            .catch((err) => setError(errorText(err)))
            .finally(() => setBusy(false))
        }}
      >
        <header className="modal-head">
          <h2>{title}</h2>
        </header>
        <label>
          이름
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="무엇을 하는 프로젝트인가요?" autoFocus maxLength={100} />
        </label>
        <label>
          설명 (선택)
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="목표, 범위 등" rows={3} maxLength={500} />
        </label>
        {error ? <div className="error-box">{error}</div> : null}
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={!name.trim() || busy}>
            저장
          </button>
        </div>
      </form>
    </div>
  )
}

export function ProjectList({ projects, onOpen, onCreated }: {
  projects: Project[]
  onOpen: (id: string) => void
  onCreated: (project: Project) => void
}) {
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState("")
  const shown = projects.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(query.toLowerCase()))
  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>프로젝트</h1>
          <button className="btn primary" onClick={() => setCreating(true)}>
            + 새 프로젝트
          </button>
        </header>
        <div className="search page-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="프로젝트 검색" aria-label="프로젝트 검색" />
        </div>
        {projects.length === 0 ? (
          <p className="page-empty">
            프로젝트로 대화를 묶고, 지침과 지식 파일을 함께 쓸 수 있습니다. 프로젝트의 모든 대화가 같은 지침과 파일을 봅니다.
          </p>
        ) : null}
        <div className="project-grid">
          {shown.map((project) => (
            <button key={project.id} className="project-card" onClick={() => onOpen(project.id)}>
              <span className="project-name">{project.name}</span>
              {project.description ? <span className="project-desc">{project.description}</span> : null}
              <small>
                {formatDate(project.updated)} 수정 · 파일 {project.files.length}개
              </small>
            </button>
          ))}
        </div>
      </div>
      {creating ? (
        <DetailsDialog
          title="새 프로젝트"
          submit={async (input) => onCreated(await projectsApi.create(input))}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </section>
  )
}

export function ProjectPage({ project, chats, composer, onChange, onDeleted, onSelectChat, onBack }: {
  project: Project
  chats: SessionInfo[]
  /** Composer that starts a chat in this project. */
  composer: ReactNode
  onChange: (project: Project) => void
  onDeleted: () => void
  onSelectChat: (id: string) => void
  onBack: () => void
}) {
  const [editing, setEditing] = useState<"details" | "instructions">()
  const [instructions, setInstructions] = useState(project.instructions)
  const [error, setError] = useState<string>()
  const [uploading, setUploading] = useState(0)
  const picker = useRef<HTMLInputElement>(null)

  async function run(action: () => Promise<Project | void>) {
    setError(undefined)
    try {
      const next = await action()
      if (next) onChange(next)
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function upload(files: FileList) {
    setUploading((n) => n + files.length)
    for (const file of Array.from(files)) {
      await run(() => projectsApi.upload(project.id, file))
      setUploading((n) => n - 1)
    }
  }

  return (
    <section className="page">
      <div className="page-inner project-layout">
        <div className="project-main">
          <button className="link back-link" onClick={onBack}>
            ← 모든 프로젝트
          </button>
          <header className="page-head">
            <div>
              <h1>{project.name}</h1>
              {project.description ? <p className="project-desc">{project.description}</p> : null}
            </div>
            <div className="page-actions">
              <button className="btn ghost" onClick={() => setEditing("details")}>
                편집
              </button>
              <button
                className="btn ghost danger"
                onClick={() => {
                  if (confirm(`'${project.name}' 프로젝트를 삭제할까요? 지침과 지식 파일이 사라집니다. 대화 기록은 남습니다.`))
                    void run(async () => {
                      await projectsApi.remove(project.id)
                      onDeleted()
                    })
                }}
              >
                삭제
              </button>
            </div>
          </header>
          {composer}
          {error ? <div className="error-box">{error}</div> : null}
          <h2 className="section-title">대화</h2>
          {chats.length === 0 ? <p className="page-empty">이 프로젝트에서 시작한 대화가 여기에 모입니다.</p> : null}
          <ul className="project-chats">
            {chats.map((chat) => (
              <li key={chat.id}>
                <button onClick={() => onSelectChat(chat.id)}>
                  <span>{chat.title || "새 대화"}</span>
                  <small>{formatDate(chat.time.updated)}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <aside className="project-side">
          <section className="side-card">
            <header>
              <h2>지침</h2>
              <button className="link" onClick={() => {
                setInstructions(project.instructions)
                setEditing("instructions")
              }}>
                {project.instructions ? "편집" : "+ 추가"}
              </button>
            </header>
            <p className={project.instructions ? "instructions-preview" : "page-empty"}>
              {project.instructions || "이 프로젝트의 모든 대화에 적용할 지시사항 (말투, 형식, 역할 등)"}
            </p>
          </section>
          <section className="side-card">
            <header>
              <h2>지식</h2>
              <button className="link" onClick={() => picker.current?.click()}>
                + 파일 추가
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) void upload(e.target.files)
                  e.target.value = ""
                }}
              />
            </header>
            {uploading ? <p className="page-empty">업로드 중… ({uploading})</p> : null}
            {project.files.length === 0 && !uploading ? (
              <p className="page-empty">문서·코드·데이터 파일을 올리면 에이전트가 필요할 때 읽습니다. 파일당 25MB까지.</p>
            ) : null}
            <ul className="knowledge-list">
              {project.files.map((file) => (
                <li key={file.name}>
                  <span className="file-ext">{file.name.split(".").pop()?.slice(0, 4).toUpperCase() || "FILE"}</span>
                  <span className="knowledge-name">
                    {file.name}
                    <small>{formatSize(file.size)}</small>
                  </span>
                  <button
                    className="icon-btn"
                    title="삭제"
                    aria-label={`${file.name} 삭제`}
                    onClick={() => void run(() => projectsApi.removeFile(project.id, file.name))}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
      {editing === "details" ? (
        <DetailsDialog
          title="프로젝트 편집"
          initial={project}
          submit={async (input) => onChange(await projectsApi.update(project.id, input))}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {editing === "instructions" ? (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setEditing(undefined)}>
          <div className="modal connector-form">
            <header className="modal-head">
              <h2>프로젝트 지침</h2>
            </header>
            <p className="modal-note">이 프로젝트의 모든 대화에서 에이전트가 따릅니다.</p>
            <textarea
              className="instructions-input"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={12}
              autoFocus
              placeholder="예: 답변은 한국어로, 결론부터. 코드는 TypeScript로 작성."
            />
            <div className="modal-actions">
              <span className="spacer" />
              <button className="btn ghost" onClick={() => setEditing(undefined)}>
                취소
              </button>
              <button
                className="btn primary"
                onClick={() =>
                  void run(async () => {
                    const next = await projectsApi.update(project.id, { instructions })
                    setEditing(undefined)
                    return next
                  })
                }
              >
                저장
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
