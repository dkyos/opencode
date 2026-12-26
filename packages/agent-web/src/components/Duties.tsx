import { useCallback, useEffect, useState } from "react"
import type { Duties, Duty, Lesson, Task, TaskState } from "../../server/duties"
import type { Wakes } from "../../server/flows"
import { agentApi, recount } from "../agentApi"
import { errorText } from "../api"
import { headline, plain } from "../plain"
import { ScheduleField, time, WaitCard, when } from "./Flows"

const STATES: Record<TaskState, string> = {
  ...{ todo: "대기", working: "진행 중", review: "승인 대기", question: "답 기다림" },
  ...{ done: "완료", failed: "실패", dropped: "그만둠" },
}

/** How much waits for the user on this page, and on the one of flows. */
const count = (data: Duties) => ({
  duties: data.waiting.length + data.duties.flatMap((duty) => duty.tasks).filter((task) => task.state === "question").length,
  flows: data.waits - data.waiting.length,
})

export function useWaits() {
  const [waits, setWaits] = useState({ duties: 0, flows: 0 })
  useEffect(() => {
    const load = () => {
      if (document.visibilityState === "visible") void agentApi<Duties>("duties").then((data) => setWaits(count(data)), () => {})
    }
    load()
    const timer = setInterval(load, 30_000)
    window.addEventListener("agent-waits", load)
    return () => {
      clearInterval(timer)
      window.removeEventListener("agent-waits", load)
    }
  }, [])
  return waits
}

type Draft = Pick<Duty, "name" | "goal" | "guide" | "schedule" | "limit"> & { id?: string; notes?: string }
const EMPTY: Draft = { name: "", goal: "", guide: "", schedule: null, limit: 1 }
const TEMPLATES: Draft[] = [
  {
    ...EMPTY,
    name: "위키 관리",
    goal: "오래되거나 서로 다른 내용을 찾아 고칠 안을 만든다.",
    guide: "- 고칠 때는 바꾸기 전과 후를 함께 보여 준다\n- 뜻이 바뀌는 수정은 먼저 묻는다",
  },
  {
    ...EMPTY,
    name: "프로젝트 진행",
    goal: "늦어지거나 막힌 프로젝트를 찾아 다음 할 일과 초안을 준비한다.",
    guide: "- 기한은 문서에 적힌 것만 쓴다\n- 가장 급한 일부터 한다",
  },
  {
    ...EMPTY,
    name: "시장 조사",
    goal: "경쟁사와 제도 변화 중 우리에게 영향이 있는 것만 골라 대응안을 만든다.",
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

  const waits = data ? count(data).duties : 0
  useEffect(recount, [waits])

  const questions = data?.duties.flatMap((duty) => duty.tasks.filter((task) => task.state === "question").map((task) => ({ duty, task }))) ?? []
  return (
    <section className="page">
      <div className="page-inner narrow">
        <header className="page-head">
          <h1>업무 에이전트</h1>
          <button className="btn primary" disabled={!data} onClick={() => setDraft(EMPTY)}>
            + 새 에이전트
          </button>
        </header>
        <p className="page-lead">
          목표를 맡기면 할 일을 스스로 찾아요. 쓰기 전에는 항상 승인을 받아요.
          {data ? <span className="page-cost">오늘 ${data.spent.toFixed(2)} 사용 · 한도 ${data.limit}</span> : null}
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        {data?.waiting.length || questions.length ? <h2 className="flow-head">확인할 일 {(data?.waiting.length ?? 0) + questions.length}개</h2> : null}
        {data?.waiting.map((item) => (
          <WaitCard key={`${item.id}-${item.output.length}`} run={item} from={data.duties.find((duty) => duty.id === item.duty)?.name} busy={busy} onDecide={(body) => void decide(item.id, body)} />
        ))}
        {questions.map(({ duty, task }) => (
          <QuestionCard key={task.id} task={task} from={duty.name} busy={busy} onSend={(text) => run(`/${duty.id}/tell`, "POST", { text, task: task.id })} />
        ))}
        {data?.duties.length ? <h2 className="flow-head">내 에이전트</h2> : null}
        {data?.duties.map((duty) => (
          <DutyCard
            key={duty.id}
            duty={duty}
            busy={busy}
            onAct={(action, body) => run(`/${duty.id}/${action}`, "POST", body ?? {})}
            onEdit={() => setDraft(duty)}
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
          wakes={data?.wakes ?? []}
          onDelete={
            draft.id
              ? () => {
                  if (!confirm(`'${draft.name}' 에이전트를 삭제할까요? 할 일, 배운 것, 메모도 지워져요.`)) return
                  void run(`/${draft.id}`, "DELETE")
                  setDraft(undefined)
                }
              : undefined
          }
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

function QuestionCard({ task, from, busy, onSend }: { task: Task; from: string; busy: boolean; onSend: (text: string) => Promise<boolean> }) {
  const { title, rest } = headline(task.title)
  const detail = [rest, plain(task.detail ?? "")].filter(Boolean).join(" ")
  return (
    <article className="ask">
      <p className="ask-from">질문 · {from}</p>
      <h3>{title}</h3>
      {detail ? <p className="ask-detail">{detail}</p> : null}
      {task.options?.length ? (
        <div className="ask-options">
          {task.options.map((option) => (
            <button key={option} className="btn ghost" disabled={busy} onClick={() => void onSend(option)}>
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <Tell label="답하기" hint={task.options?.length ? "또는 직접 답하기" : "답을 적으면 이어서 일해요"} busy={busy} onSend={onSend} />
    </article>
  )
}

function DutyCard({ duty, busy, onAct, onEdit }: {
  duty: Duties["duties"][number]
  busy: boolean
  onAct: (action: "start" | "stop" | "tell" | "lesson", body?: object) => Promise<boolean>
  onEdit: () => void
}) {
  const open = duty.tasks.filter((task) => !task.ended && task.state !== "question")
  const past = duty.tasks.filter((task) => task.ended && task.work).toReversed()
  const status = duty.shift?.learn ? "들은 말을 돌아보는 중" : duty.shift?.plan ? "할 일을 찾는 중" : duty.shift ? "일하는 중" : "쉬는 중"
  return (
    <article className="duty">
      <header>
        <div className="duty-title">
          <h3>{duty.name}</h3>
          <p>
            <span className={`dot ${duty.shift ? "running" : ""}`} /> {status}
            {duty.schedule ? ` · ${when(duty.schedule)}` : ""}
          </p>
        </div>
        <button className="btn ghost" onClick={onEdit}>
          편집
        </button>
        <button className={`btn ${duty.shift ? "ghost" : "primary"}`} disabled={busy} onClick={() => void onAct(duty.shift ? "stop" : "start")}>
          {duty.shift ? "멈추기" : "일 시작"}
        </button>
      </header>
      {duty.last?.note ? <p className="duty-note">{duty.last.note}</p> : null}
      {duty.last?.report ? (
        <section>
          <h4>최근 보고 {duty.last.at ? <small>{time(duty.last.at)}</small> : null}</h4>
          <Report text={plain(duty.last.report)} />
        </section>
      ) : (
        <p className="duty-text">{duty.goal}</p>
      )}
      {open.length ? (
        <section>
          <h4>할 일 {open.length}개</h4>
          <TaskList tasks={open} />
        </section>
      ) : null}
      {past.length ? (
        <details>
          <summary>지난 일 {past.length}개</summary>
          <TaskList tasks={past} />
        </details>
      ) : null}
      {duty.lessons?.length ? (
        <details>
          <summary>배운 것 {duty.lessons.length}개</summary>
          <ul className="task-list">
            {duty.lessons
              .toSorted((a, b) => b.at - a.at)
              .map((lesson) => (
                <LessonRow key={lesson.id} lesson={lesson} busy={busy} onSave={(text) => onAct("lesson", { id: lesson.id, text })} />
              ))}
          </ul>
        </details>
      ) : null}
      <details>
        <summary>목표와 메모</summary>
        <h4>목표</h4>
        <p className="duty-text">{duty.goal}</p>
        {duty.guide ? (
          <>
            <h4>지킬 것</h4>
            <p className="duty-text">{duty.guide}</p>
          </>
        ) : null}
        {duty.notes ? (
          <>
            <h4>에이전트의 메모</h4>
            <p className="duty-text">{duty.notes}</p>
          </>
        ) : null}
        <p className="duty-cost">
          오늘 ${duty.spent.toFixed(2)} 사용 · 하루 한도 ${duty.limit}
        </p>
      </details>
      <Tell label="보내기" hint="이 에이전트에게 할 말" busy={busy} onSend={(text) => onAct("tell", { text })} />
    </article>
  )
}

/** What the agent took from the user's words, which it shows, and the user can correct. */
function LessonRow({ lesson, busy, onSave }: { lesson: Lesson; busy: boolean; onSave: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState<string>()
  if (text !== undefined)
    return (
      <li>
        <form
          className="flow-add"
          onSubmit={(e) => {
            e.preventDefault()
            void onSave(text).then((ok) => ok && setText(undefined))
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} aria-label="배운 것 고치기" autoFocus />
          <button type="button" className="btn ghost" onClick={() => setText(undefined)}>
            취소
          </button>
          <button className="btn primary" disabled={busy || !text.trim()}>
            저장
          </button>
        </form>
      </li>
    )
  return (
    <li>
      <div>
        <span>{lesson.text}</span>
        <p className="cut" title={lesson.said}>
          하신 말: “{lesson.said}”
        </p>
        <small>{time(lesson.at)}</small>
      </div>
      <button className="link" onClick={() => setText(lesson.text)}>
        고치기
      </button>
      <button className="link" disabled={busy} onClick={() => confirm("이 내용을 잊게 할까요?") && void onSave("")}>
        지우기
      </button>
    </li>
  )
}

/** Shows a long report in part first. */
function Report({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const long = text.length > 160
  return (
    <>
      <p className={`duty-text${long && !all ? " cut" : ""}`}>{text}</p>
      {long ? (
        <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "접기" : "더 보기"}
        </button>
      ) : null}
    </>
  )
}

const TaskList = ({ tasks }: { tasks: Task[] }) => (
  <ul className="task-list">
    {tasks.map((task) => {
      const about = plain(task.note ?? task.why)
      return (
        <li key={task.id}>
          <div>
            {task.session ? <a href={`#/s/${task.session}`}>{plain(task.title)}</a> : <span>{plain(task.title)}</span>}
            {about ? (
              <p className="cut" title={about}>
                {about}
              </p>
            ) : null}
            {task.ended ? <small>{time(task.ended)}</small> : null}
          </div>
          <span className={`chip ${task.state}`}>{STATES[task.state]}</span>
        </li>
      )
    })}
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

function DutyDialog({ initial, most, wakes, onSaved, onDelete, onClose }: {
  initial: Draft
  most: number
  wakes: Wakes
  onSaved: (duties: Duties) => void
  onDelete?: () => void
  onClose: () => void
}) {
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
  const title = draft.id ? "에이전트 편집" : "새 에이전트"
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
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="예: 위키 관리" autoFocus />
        </label>
        <label>
          목표
          <textarea value={draft.goal} onChange={(e) => setDraft({ ...draft, goal: e.target.value })} rows={4} maxLength={2000} placeholder="어떤 상태가 되면 좋을까요? 방법은 적지 않아도 돼요" />
        </label>
        <label>
          지킬 것 (선택)
          <textarea value={draft.guide} onChange={(e) => setDraft({ ...draft, guide: e.target.value })} rows={4} maxLength={4000} placeholder="예: 영업팀 문서만 본다. 고치기 전에 먼저 묻는다" />
        </label>
        {draft.notes ? (
          <label>
            에이전트의 메모
            <textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} rows={4} maxLength={4000} />
          </label>
        ) : null}
        <label>
          하루 비용 한도 (달러, 최대 {most})
          <input type="number" required min={0.1} max={most} step={0.1} value={draft.limit} onChange={(e) => setDraft({ ...draft, limit: Number(e.target.value) })} />
        </label>
        <ScheduleField wakes={wakes} schedule={draft.schedule} onChange={(schedule) => setDraft({ ...draft, schedule })} />
        {error ? <div className="error-box">{error}</div> : null}
        <div className="modal-actions">
          {onDelete ? (
            <button type="button" className="btn ghost danger" onClick={onDelete}>
              삭제
            </button>
          ) : null}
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
