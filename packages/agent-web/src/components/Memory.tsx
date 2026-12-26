import { useCallback, useEffect, useState } from "react"
import type { Memory } from "../../server/memory"
import { agentApi } from "../agentApi"
import { errorText } from "../api"

/** What the agent knows about the user in every chat, and what it suggests to remember. */
export function MemoryPage() {
  const [list, setList] = useState<Memory[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState("")
  const [editing, setEditing] = useState<{ id: string; text: string }>()

  const run = useCallback(async (path = "", method = "GET", body?: object) => {
    setBusy(true)
    setError(undefined)
    try {
      setList((await agentApi<{ memories: Memory[] }>(`memory${path}`, method, body)).memories)
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => void run(), [run])

  const row = (item: Memory) => editing?.id === item.id ? (
    <li key={item.id}>
      <form
        className="flow-add"
        onSubmit={(e) => {
          e.preventDefault()
          if (editing.text.trim()) void run(`/${item.id}`, "PATCH", { text: editing.text }).then((ok) => ok && setEditing(undefined))
        }}
      >
        <input value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} maxLength={500} aria-label="기억 고치기" autoFocus />
        <button type="button" className="btn ghost" onClick={() => setEditing(undefined)}>
          취소
        </button>
        <button className="btn primary" disabled={busy || !editing.text.trim()}>
          저장
        </button>
      </form>
    </li>
  ) : (
    <li key={item.id}>
      <span className="connector-name">
        {item.text}
        <small>
          {new Date(item.created).toLocaleDateString("ko-KR")}
          {item.session ? (
            <>
              {" · "}
              <a href={`#/s/${encodeURIComponent(item.session)}`}>나온 대화</a>
            </>
          ) : (
            " · 직접 추가"
          )}
        </small>
      </span>
      {item.active ? (
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() => setEditing({ id: item.id, text: item.text })}
        >
          편집
        </button>
      ) : (
        <button className="btn primary" disabled={busy} onClick={() => void run(`/${item.id}`, "PATCH", { active: true })}>
          기억하기
        </button>
      )}
      <button
        className="btn ghost danger"
        disabled={busy}
        onClick={() => {
          if (!item.active || confirm("이 기억을 지울까요?")) void run(`/${item.id}`, "DELETE")
        }}
      >
        {item.active ? "삭제" : "버리기"}
      </button>
    </li>
  )
  const drafts = list?.filter((item) => !item.active) ?? []
  const kept = list?.filter((item) => item.active) ?? []

  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>기억</h1>
        </header>
        <p className="page-lead">
          모든 대화에서 참고할 내용이에요. 비밀번호 같은 값은 넣지 마세요.
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        <form
          className="flow-add"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) void run("", "POST", { text }).then((ok) => ok && setText(""))
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
            placeholder="예: 보고서는 표와 요약 세 줄로 정리해 주세요"
            aria-label="새 기억"
          />
          <button className="btn primary" disabled={busy || !text.trim()}>
            추가
          </button>
        </form>
        {drafts.length ? (
          <>
            <h2 className="flow-head">확인이 필요한 제안 {drafts.length}개</h2>
            <ul className="connector-list">{drafts.map(row)}</ul>
          </>
        ) : null}
        <h2 className="flow-head">기억하는 내용</h2>
        <ul className="connector-list">
          {kept.map(row)}
          {list && !kept.length ? <li className="files-empty">아직 없어요. 직접 추가하거나 대화에서 “기억해 줘”라고 말해 보세요.</li> : null}
        </ul>
      </div>
    </section>
  )
}
