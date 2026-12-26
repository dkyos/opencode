import { useCallback, useEffect, useState } from "react"
import type { Duties, Duty, Task, TaskState } from "../../server/duties"
import { agentApi } from "../agentApi"
import { errorText } from "../api"
import { ScheduleField, time, WaitCard, when } from "./Flows"

const STATES: Record<TaskState, string> = {
  ...{ todo: "할 일", working: "작업 중", review: "승인 대기", question: "답 기다림" },
  ...{ done: "완료", failed: "실패", dropped: "그만둠" },
}
const DOTS: Record<TaskState, string> = {
  ...{ todo: "", working: "running", review: "running", question: "running" },
  ...{ done: "completed", failed: "error", dropped: "" },
}

type Draft = Pick<Duty, "name" | "goal" | "guide" | "schedule" | "limit"> & { id?: string; notes?: string }
const EMPTY: Draft = { name: "", goal: "", guide: "", schedule: null, limit: 1 }
const TEMPLATES: Draft[] = [
  {
    ...EMPTY,
    name: "위키 관리 담당",
    goal: "팀 위키를 믿고 쓸 수 있는 상태로 유지한다. 오래된 내용, 서로 어긋나는 내용, 빠진 문서를 찾아 고칠 안을 만든다.",
    guide: "- 고칠 때는 바꾸기 전과 후를 함께 보여 준다\n- 뜻이 바뀌는 수정은 먼저 묻는다",
  },
  {
    ...EMPTY,
    name: "프로젝트 진행 담당",
    goal: "위키에 있는 프로젝트의 기한과 할 일을 지켜보고, 늦어지거나 막힌 일을 찾아 다음 행동과 필요한 초안을 준비한다.",
    guide: "- 기한은 문서에 적힌 것만 쓴다\n- 가장 급한 일부터 한다",
  },
  {
    ...EMPTY,
    name: "시장 조사 담당",
    goal: "우리 사업 분야의 경쟁사와 제도 변화를 살피고, 우리에게 영향이 있는 것만 골라 대응안과 함께 위키에 정리한다.",
    guide: "- 수치와 사실마다 출처 링크를 단다\n- 영향이 분명하지 않으면 올리지 않는다",
  },
]

/** Agents that find their work themselves. What they need from the user comes first. */
export function DutyPage() {
  const [data, setData] = useState<Duties>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft>()

  /** Whether it worked. */
  const run = useCallback(async (path = "", method = "GET", body?: object) => {
    setBusy(true)
    setError(undefined)
    try {
      setData(await agentApi<Duties>(`duties${path}`, method, body))
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => void run(), [run])
  const going = data?.duties.some((duty) => duty.shift || duty.tasks.some((task) => task.state === "working"))
  useEffect(() => {
    const timer = setInterval(
      () => void agentApi<Duties>("duties").then(setData, () => {}),
      going ? 3000 : 20_000,
    )
    return () => clearInterval(timer)
  }, [going])

  async function decide(id: string, body: object) {
    setBusy(true)
    setError(undefined)
    await agentApi(`flows/runs/${id}`, "POST", body).then(
      () => run(),
      (err) => setError(errorText(err)),
    )
    setBusy(false)
  }

  const questions = data?.duties.flatMap((duty) => duty.tasks.filter((task) => task.state === "question").map((task) => ({ duty, task }))) ?? []
  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>담당 에이전트</h1>
          <button className="btn primary" disabled={!data} onClick={() => setDraft(EMPTY)}>
            + 새 담당
          </button>
        </header>
        <p className="modal-note">
          목표를 맡기면 할 일을 스스로 찾아 진행해요. 자료를 읽고 초안을 만드는 일은 알아서 하고, 무언가를 쓰기 전에는 승인을 받아요.
          {data ? ` 오늘 업무와 담당이 함께 쓴 비용 $${data.spent.toFixed(2)} / $${data.limit}` : ""}
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        {data?.waiting.length || questions.length ? <h2 className="flow-head">확인할 일 {(data?.waiting.length ?? 0) + questions.length}개</h2> : null}
        {data?.waiting.map((item) => (
          <WaitCard key={`${item.id}-${item.step}`} run={item} busy={busy} onDecide={(body) => void decide(item.id, body)} />
        ))}
        {questions.map(({ duty, task }) => (
          <article key={task.id} className="project-card style-card flow-wait">
            <header>
              <span className="project-name">{task.title}</span>
              <small>{duty.name}의 질문</small>
            </header>
            <Tell label="답하기" hint="답하면 이어서 일해요" busy={busy} onSend={(text) => run(`/${duty.id}/tell`, "POST", { text, task: task.id })} />
          </article>
        ))}
        {data?.duties.map((duty) => (
          <DutyCard
            key={duty.id}
            duty={duty}
            busy={busy}
            onAct={(action, body) => run(`/${duty.id}/${action}`, "POST", body ?? {})}
            onEdit={() => setDraft(duty)}
            onDelete={() => {
              if (confirm(`'${duty.name}' 담당을 삭제할까요? 할 일과 업무 노트도 지워져요.`)) void run(`/${duty.id}`, "DELETE")
            }}
          />
        ))}
        {data && !data.duties.length ? (
          <>
            <h2 className="flow-head">이런 일을 맡겨 보세요</h2>
            <div className="project-grid">
              {TEMPLATES.map((item) => (
                <article key={item.name} className="project-card style-card">
                  <header>
                    <span className="project-name">{item.name}</span>
                  </header>
                  <p className="style-prompt">{item.goal}</p>
                  <footer>
                    <button className="btn ghost" onClick={() => setDraft(item)}>
                      살펴보기
                    </button>
                  </footer>
                </article>
              ))}
            </div>
          </>
        ) : null}
      </div>
      {draft ? (
        <DutyDialog
          initial={draft}
          most={data?.limit ?? 2}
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

function DutyCard({ duty, busy, onAct, onEdit, onDelete }: {
  duty: Duties["duties"][number]
  busy: boolean
  onAct: (action: "start" | "stop" | "tell", body?: object) => Promise<boolean>
  onEdit: () => void
  onDelete: () => void
}) {
  const open = duty.tasks.filter((task) => !task.ended && task.state !== "question")
  const past = duty.tasks.filter((task) => task.ended && task.work).toReversed()
  const status = duty.shift?.plan ? "상황을 보고 계획하는 중" : duty.shift ? "일하는 중" : "쉬는 중"
  return (
    <article className="duty">
      <header>
        <span className={`dot ${duty.shift ? "running" : ""}`} />
        <h2>{duty.name}</h2>
        <small>
          {status} · {duty.schedule ? when(duty.schedule) : "직접 시작"} · 오늘 ${duty.spent.toFixed(2)} / ${duty.limit}
        </small>
        <span className="spacer" />
        <button className="btn ghost" onClick={onEdit}>
          편집
        </button>
        <button className="btn ghost danger" disabled={busy} onClick={onDelete}>
          삭제
        </button>
        <button className={`btn ${duty.shift ? "ghost" : "primary"}`} disabled={busy} onClick={() => void onAct(duty.shift ? "stop" : "start")}>
          {duty.shift ? "멈추기" : "일 시작"}
        </button>
      </header>
      <p className="duty-goal">{duty.goal}</p>
      {duty.last?.report ? <p className="duty-report">{duty.last.report}</p> : null}
      {duty.last?.note ? <div className="error-box">{duty.last.note}</div> : null}
      {open.length ? <TaskList tasks={open} /> : null}
      {past.length ? (
        <details open={!open.length}>
          <summary>지난 일 {past.length}개</summary>
          <TaskList tasks={past} />
        </details>
      ) : null}
      {duty.notes ? (
        <details>
          <summary>업무 노트 (편집에서 고칠 수 있어요)</summary>
          <p className="duty-goal">{duty.notes}</p>
        </details>
      ) : null}
      <Tell label="전하기" hint="할 말을 전하면 일을 시작해요" busy={busy} onSend={(text) => onAct("tell", { text })} />
    </article>
  )
}

const TaskList = ({ tasks }: { tasks: Task[] }) => (
  <ul className="connector-list">
    {tasks.map((task) => (
      <li key={task.id}>
        <span className={`dot ${DOTS[task.state]}`} />
        <span className="connector-name">
          {task.session ? <a href={`#/s/${task.session}`}>{task.title}</a> : task.title}
          <small>
            {STATES[task.state]}
            {task.ended ? ` · ${time(task.ended)}` : ""}
            {task.note ? ` · ${task.note}` : task.why ? ` · ${task.why}` : ""}
          </small>
        </span>
      </li>
    ))}
  </ul>
)

function Tell({ label, hint, busy, onSend }: { label: string; hint: string; busy: boolean; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("")
  return (
    <form
      className="duty-tell"
      onSubmit={(e) => {
        e.preventDefault()
        void onSend(text).then((sent) => sent && setText(""))
      }}
    >
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={2000} placeholder={hint} aria-label={hint} />
      <button className="btn ghost" disabled={busy || !text.trim()}>
        {label}
      </button>
    </form>
  )
}

function DutyDialog({ initial, most, onSaved, onClose }: { initial: Draft; most: number; onSaved: (duties: Duties) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const valid = draft.name.trim() && draft.goal.trim() && (!draft.schedule || draft.schedule.days.length)
  const close = () => {
    if (draft === initial || confirm("저장하지 않은 내용이 사라져요. 닫을까요?")) onClose()
  }
  async function save() {
    if (!valid || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const { id, name, goal, guide, schedule, limit } = draft
      // The agent may have written new notes meanwhile; they are sent only when they were changed here.
      const notes = draft.notes === initial.notes ? {} : { notes: draft.notes }
      onSaved(await agentApi<Duties>(id ? `duties/${id}` : "duties", id ? "PATCH" : "POST", { name, goal, guide, schedule, limit, ...notes }))
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  const title = draft.id ? "담당 편집" : "새 담당"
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
          void save()
        }}
      >
        <header className="modal-head">
          <h2>{title}</h2>
        </header>
        <label>
          이름
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="예: 위키 관리 담당" autoFocus />
        </label>
        <label>
          목표
          <textarea value={draft.goal} onChange={(e) => setDraft({ ...draft, goal: e.target.value })} rows={4} maxLength={2000} placeholder="무엇이 이루어져 있어야 하나요? 하는 방법은 적지 않아도 돼요" />
        </label>
        <label>
          지킬 것 (선택)
          <textarea value={draft.guide} onChange={(e) => setDraft({ ...draft, guide: e.target.value })} rows={4} maxLength={4000} placeholder="볼 곳, 하지 말 것, 먼저 물어볼 것" />
        </label>
        {draft.notes ? (
          <label>
            업무 노트
            <textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} rows={4} maxLength={4000} />
          </label>
        ) : null}
        <label>
          하루 비용 (달러, 최대 {most})
          <input type="number" required min={0.1} max={most} step={0.1} value={draft.limit} onChange={(e) => setDraft({ ...draft, limit: Number(e.target.value) })} />
        </label>
        <ScheduleField schedule={draft.schedule} onChange={(schedule) => setDraft({ ...draft, schedule })} />
        {error ? <div className="error-box">{error}</div> : null}
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            취소
          </button>
          <button className="btn primary" disabled={!valid || busy}>
            저장
          </button>
        </div>
      </form>
    </div>
  )
}
