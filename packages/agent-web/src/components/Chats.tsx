import { useState } from "react"
import type { SessionInfo } from "@opencode/client"
import { client } from "../api"
import { useSessions } from "../store"
import { isBusy } from "../subagents"

const PAGE = 50
const VIEWS = { active: "대화", archived: "보관함" }
type View = keyof typeof VIEWS

/** Every conversation, for tidying up: find, open, archive or delete, many at once. */
export function ChatSettings({
  onOpen,
  onChanged,
}: {
  onOpen: (id: string) => void
  /** The rest of the app shows these conversations too. `gone` are deleted. */
  onChanged: (gone: string[]) => void
}) {
  const [view, setView] = useState<View>("active")
  return (
    <div className="settings-section">
      <div className="segmented wide" role="radiogroup" aria-label="보기">
        {(Object.keys(VIEWS) as View[]).map((key) => (
          <button
            key={key}
            role="radio"
            aria-checked={view === key}
            className={view === key ? "on" : ""}
            onClick={() => setView(key)}
          >
            {VIEWS[key]}
          </button>
        ))}
      </div>
      <ChatList key={view} archived={view === "archived"} onOpen={onOpen} onChanged={onChanged} />
    </div>
  )
}

function ChatList({
  archived,
  onOpen,
  onChanged,
}: {
  archived: boolean
  onOpen: (id: string) => void
  onChanged: (gone: string[]) => void
}) {
  const { sessions, loaded, error, reload } = useSessions(archived)
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [limit, setLimit] = useState(PAGE)
  const [progress, setProgress] = useState<string>()
  const [failure, setFailure] = useState<string>()

  const needle = query.trim().toLowerCase()
  const found = sessions.filter((session) => titleOf(session).toLowerCase().includes(needle))
  // Only what the search shows is acted on: nobody expects a hidden conversation to be deleted.
  const chosen = found.filter((session) => picked.has(session.id))
  const all = found.length > 0 && chosen.length === found.length

  const pick = (id: string, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(id)
    else next.delete(id)
    setPicked(next)
  }

  async function run(label: string, action: (sessionID: string) => Promise<unknown>, removes: boolean) {
    setFailure(undefined)
    const waiting = chosen.map((session) => session.id)
    const total = waiting.length
    const done: string[] = []
    const work = async () => {
      for (let id = waiting.shift(); id; id = waiting.shift()) {
        const ok = await action(id).then(
          () => true,
          // Already deleted elsewhere: what was asked for.
          (err) => removes && (err as { _tag?: string })._tag === "SessionNotFoundError",
        )
        if (ok) done.push(id)
        setProgress(`${label} 중 ${done.length}/${total}`)
      }
    }
    await Promise.all([work(), work(), work(), work()])
    setProgress(undefined)
    setPicked(new Set([...picked].filter((id) => !done.includes(id))))
    if (done.length < total) setFailure(`${total - done.length}개는 ${label}하지 못했어요. 다시 시도해 주세요.`)
    onChanged(removes ? done : [])
    await reload()
  }

  const remove = () => {
    const working = chosen.filter(isBusy).length
    const note = working ? `\n작업 중인 대화 ${working}개도 중단하고 지워요.` : ""
    if (confirm(`대화 ${chosen.length}개를 삭제할까요? 되돌릴 수 없어요.${note}`))
      void run("삭제", (sessionID) => client.session.remove({ sessionID }), true)
  }
  const move = () =>
    void run(
      archived ? "복원" : "보관",
      (sessionID) => client.session.update({ sessionID, archived: !archived }),
      false,
    )

  return (
    <>
      <input
        className="chats-search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setLimit(PAGE)
        }}
        placeholder="제목으로 찾기"
        aria-label="제목으로 찾기"
      />
      {error || failure ? <div className="error-box">{failure ?? error}</div> : null}
      <div className="chats-bar">
        <label>
          <input
            type="checkbox"
            checked={all}
            disabled={!found.length || progress !== undefined}
            onChange={() => setPicked(new Set(all ? [] : found.map((session) => session.id)))}
          />
          {progress ??
            (chosen.length ? `${found.length}개 중 ${chosen.length}개 선택` : `전체 선택 (${found.length}개)`)}
        </label>
        <button className="btn ghost" disabled={!chosen.length || progress !== undefined} onClick={move}>
          {archived ? "복원" : "보관"}
        </button>
        <button className="btn ghost danger" disabled={!chosen.length || progress !== undefined} onClick={remove}>
          삭제
        </button>
      </div>
      <ul className="connector-list chats">
        {found.slice(0, limit).map((session) => (
          <li key={session.id}>
            <input
              type="checkbox"
              checked={picked.has(session.id)}
              disabled={progress !== undefined}
              onChange={(e) => pick(session.id, e.target.checked)}
              aria-label={`${titleOf(session)} 선택`}
            />
            <button className="connector-name" onClick={() => onOpen(session.id)} title="대화 열기">
              <span>{titleOf(session)}</span>
              <small>
                {new Date(session.time.updated).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })}
                {isBusy(session) ? " · 작업 중" : ""}
              </small>
            </button>
          </li>
        ))}
        {found.length === 0 ? (
          <li className="files-empty">
            {!loaded
              ? "불러오는 중…"
              : needle
                ? "찾는 대화가 없습니다"
                : archived
                  ? "보관한 대화가 없습니다"
                  : "아직 대화가 없습니다"}
          </li>
        ) : null}
      </ul>
      {found.length > limit ? (
        <button className="btn ghost" onClick={() => setLimit(limit + PAGE)}>
          더 보기 ({found.length - limit}개 남음)
        </button>
      ) : null}
      <p className="modal-note">
        {archived
          ? "보관한 대화는 사이드바와 검색에 나오지 않아요. 복원하면 다시 나와요."
          : "보관하면 사이드바에서 숨기고, 삭제하면 서브에이전트 기록까지 지워요. 작업 폴더의 파일은 그대로예요."}
      </p>
    </>
  )
}

const titleOf = (session: SessionInfo) => session.title || "새 대화"
