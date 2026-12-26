import { useCallback, useEffect, useState } from "react"
import type { Flow, Flows, Run, Schedule, Step } from "../../server/flows"
import { agentApi } from "../agentApi"
import { errorText } from "../api"

export const DAYS = ["일", "월", "화", "수", "목", "금", "토"]
const STEPS: Record<Step["type"], { name: string; help: string; hint: string }> = {
  agent: { name: "에이전트", help: "읽기만 하며 자료를 모으고 결과를 써요", hint: "예: 이번 주 위키에서 바뀐 내용을 요약해 줘" },
  check: { name: "검사", help: "다른 에이전트가 바로 앞 결과를 확인해요. 통과할 때까지 두 번 더 고쳐요", hint: "예: 모든 수치에 출처가 있다" },
  approve: { name: "승인", help: "내가 확인할 때까지 기다려요", hint: "" },
  write: { name: "실행", help: "승인한 내용대로 쓰기 도구를 써요", hint: "예: 승인된 요약을 위키 ‘주간 보고’에 올려 줘" },
}
const STATES: Record<Run["state"], string> = { running: "진행 중", waiting: "승인 대기", done: "완료", failed: "실패", stopped: "멈춤" }
const DOTS: Record<Run["state"], string> = { running: "running", waiting: "running", done: "completed", failed: "error", stopped: "" }

type Draft = { id?: string; name: string; steps: Step[]; schedule: Schedule | null; quiet: boolean }
const EMPTY: Draft = { name: "", steps: [{ type: "agent", text: "" }], schedule: null, quiet: false }
const TEMPLATES: Draft[] = [
  {
    name: "아침 브리핑",
    steps: [
      { type: "agent", text: "오늘 날짜를 확인하고, 내가 관심 있는 분야(기억 참고)의 어제와 오늘 주요 소식을 웹에서 찾아 중요한 것 다섯 개만 한 줄씩 정리해 줘. 줄마다 출처 링크를 붙여 줘." },
    ],
    schedule: { days: [1, 2, 3, 4, 5], time: "08:00" },
    quiet: false,
  },
  {
    name: "먼저 제안하기",
    steps: [
      { type: "agent", text: "작업 폴더와 연결된 위키에서 기한이 다가오거나 답이 없는 일, 서로 어긋나는 내용을 찾아 줘. 내가 지금 하면 좋을 일을 최대 세 개만 이유와 함께 제안해 줘. 사소한 것은 빼 줘." },
    ],
    schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
    quiet: true,
  },
  {
    name: "주간 요약 올리기",
    steps: [
      { type: "agent", text: "위키에서 지난 7일 동안 바뀐 내용을 읽고 한 주 요약을 써 줘. 한 일, 결정한 것, 다음 주 할 일로 나눠 줘." },
      { type: "check", text: "항목마다 근거가 된 위키 페이지가 적혀 있고, 세 부분이 모두 있다." },
      { type: "approve", text: "" },
      { type: "write", text: "승인된 요약을 위키에 새 페이지로 올려 줘. 제목은 ‘주간 요약’과 날짜로 해 줘." },
    ],
    schedule: null,
    quiet: false,
  },
]

export const when = (schedule: Schedule) =>
  `${schedule.days.length === 7 ? "매일" : schedule.days.map((day) => DAYS[day]).join("·")} ${schedule.time}`
export const time = (at: number) => new Date(at).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })

/** Work in fixed steps: made here or suggested by the agent, started by hand or by a schedule. */
export function FlowPage() {
  const [data, setData] = useState<Flows>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft>()

  const run = useCallback(async (path = "", method = "GET", body?: object) => {
    setBusy(true)
    setError(undefined)
    try {
      setData(await agentApi<Flows>(`flows${path}`, method, body))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => void run(), [run])
  const going = data?.runs.some((item) => !item.duty && item.state === "running")
  useEffect(() => {
    const timer = setInterval(
      () => void agentApi<Flows>("flows").then(setData, () => {}),
      going ? 3000 : 20_000,
    )
    return () => clearInterval(timer)
  }, [going])

  // The work of agents is on their own page.
  const runs = data?.runs.filter((item) => !item.duty) ?? []
  const waiting = runs.filter((item) => item.state === "waiting")
  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>업무</h1>
          <button className="btn primary" disabled={!data} onClick={() => setDraft(EMPTY)}>
            + 새 업무
          </button>
        </header>
        <p className="modal-note">
          반복하는 일을 정해진 순서로 맡겨요. 승인하기 전에는 읽기만 해요. 예약은 앱이 켜져 있을 때 제시간에 실행돼요. 꺼져
          있으면 {data?.wakes.length ? `매일 ${data.wakes.map((hour) => `${hour}시`).join(", ")}에 깨어나거나 ` : ""}앱을 열 때, 하루 안에
          실행돼요.
          {data ? ` 오늘 쓴 비용 $${data.spent.toFixed(2)} / $${data.limit}` : ""}
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        {waiting.map((item) => (
          <WaitCard key={item.id} run={item} busy={busy} onDecide={(body) => void run(`/runs/${item.id}`, "POST", body)} />
        ))}
        <div className="project-grid">
          {data?.flows.map((flow) => (
            <FlowCard
              key={flow.id}
              flow={flow}
              busy={busy || Boolean(data.runs.some((item) => item.flow === flow.id && !item.ended))}
              onRun={() => void run(`/${flow.id}/run`, "POST", {})}
              onEdit={() => setDraft(flow)}
              onDelete={() => {
                if (confirm(`'${flow.name}' 업무를 삭제할까요? 실행 기록은 남아요.`)) void run(`/${flow.id}`, "DELETE")
              }}
            />
          ))}
        </div>
        {data && !data.flows.length ? (
          <>
            <h2 className="flow-head">이런 업무로 시작해 보세요</h2>
            <div className="project-grid">
              {TEMPLATES.map((item) => (
                <article key={item.name} className="project-card style-card">
                  <header>
                    <span className="project-name">{item.name}</span>
                  </header>
                  <p className="style-prompt">{item.steps[0]!.text}</p>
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
        {runs.length ? (
          <>
            <h2 className="flow-head">실행 기록</h2>
            <ul className="connector-list">
              {runs.slice(0, 30).map((item) => (
                <li key={item.id}>
                  <span className={`dot ${DOTS[item.state]}`} />
                  <span className="connector-name">
                    <a href={`#/s/${item.session}`}>{item.name}</a>
                    <small>
                      {STATES[item.state]}
                      {item.state === "running" ? ` · ${item.step + 1}/${item.steps.length} ${STEPS[item.steps[item.step]?.type ?? "agent"].name}` : ""}
                      {` · ${time(item.started)}${item.scheduled ? " 예약" : ""} · $${item.cost.toFixed(3)}`}
                      {item.note ? ` · ${item.note}` : ""}
                    </small>
                  </span>
                  {item.state === "running" ? (
                    <button className="btn ghost" disabled={busy} onClick={() => void run(`/runs/${item.id}`, "POST", { action: "stop" })}>
                      멈추기
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      {draft ? (
        <FlowDialog
          initial={draft}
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

/** A result that waits: approve it, say what to change, or refuse it. */
export function WaitCard({ run, busy, onDecide }: {
  run: Pick<Run, "name" | "session" | "output" | "steps" | "step">
  busy: boolean
  onDecide: (body: { action: "approve" | "revise" | "stop"; text?: string }) => void
}) {
  const [text, setText] = useState("")
  return (
    <article className="project-card style-card flow-wait">
      <header>
        <span className="project-name">{run.name}: 승인할까요?</span>
      </header>
      <div className="flow-output">{run.output}</div>
      <p className="modal-note">승인하면: {run.steps[run.step + 1]?.text ?? "여기서 끝나요"}</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        maxLength={2000}
        placeholder="고칠 점이나 거절하는 이유 (승인할 때는 비워 두세요)"
        aria-label={`${run.name}: 고칠 점`}
      />
      <footer>
        <a className="btn ghost question-link" href={`#/s/${run.session}`}>
          대화 보기
        </a>
        <span className="spacer" />
        <button className="btn ghost" disabled={busy} onClick={() => onDecide({ action: "stop", text })}>
          거절
        </button>
        <button className="btn ghost" disabled={busy || !text.trim()} onClick={() => onDecide({ action: "revise", text })}>
          수정 요청
        </button>
        <button className="btn primary" disabled={busy || Boolean(text.trim())} onClick={() => onDecide({ action: "approve" })}>
          승인
        </button>
      </footer>
    </article>
  )
}

export function ScheduleField({ schedule, onChange }: { schedule: Schedule | null; onChange: (schedule: Schedule | null) => void }) {
  return (
    <>
      <label className="flow-check">
        <input
          type="checkbox"
          checked={Boolean(schedule)}
          onChange={(e) => onChange(e.target.checked ? { days: [1, 2, 3, 4, 5], time: "09:00" } : null)}
        />
        예약 실행
      </label>
      {schedule ? (
        <div className="flow-step-head">
          {DAYS.map((name, day) => {
            const on = schedule.days.includes(day)
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                aria-label={`${name}요일`}
                className={`btn flow-day ${on ? "primary" : "ghost"}`}
                onClick={() => onChange({ ...schedule, days: on ? schedule.days.filter((d) => d !== day) : [...schedule.days, day].toSorted() })}
              >
                {name}
              </button>
            )
          })}
          <input type="time" required value={schedule.time} aria-label="시각" onChange={(e) => onChange({ ...schedule, time: e.target.value })} />
        </div>
      ) : null}
    </>
  )
}

function FlowCard({ flow, busy, onRun, onEdit, onDelete }: {
  flow: Flow
  busy: boolean
  onRun: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <article className={`project-card style-card${flow.draft ? " on" : ""}`}>
      <header>
        <span className="project-name">{flow.name}</span>
        <small>{flow.draft ? "에이전트의 제안" : `버전 ${flow.version}`}</small>
      </header>
      <p className="style-prompt">{flow.steps.map((step) => STEPS[step.type].name).join(" → ")}</p>
      <p className="modal-note">
        {flow.schedule ? when(flow.schedule) : "직접 실행"}
        {flow.quiet ? " · 알릴 것이 있을 때만 알림" : ""}
      </p>
      <footer>
        <button className={`btn ${flow.draft ? "primary" : "ghost"}`} onClick={onEdit}>
          {flow.draft ? "확인하기" : "편집"}
        </button>
        <button className="btn ghost danger" disabled={busy} onClick={onDelete}>
          삭제
        </button>
        <span className="spacer" />
        {flow.draft ? null : (
          <button className="btn primary" disabled={busy} onClick={onRun}>
            지금 실행
          </button>
        )}
      </footer>
    </article>
  )
}

/** The steps that may follow `before`, as server/flows.ts has them. */
const allowed = (before?: Step["type"]): Step["type"][] =>
  !before ? ["agent"] : ["agent", ...(before === "agent" ? ["check" as const] : []), ...(before === "approve" ? ["write" as const] : ["approve" as const])]

function FlowDialog({ initial, onSaved, onClose }: { initial: Draft; onSaved: (flows: Flows) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const history = (initial as Partial<Flow>).history ?? []
  const steps = draft.steps
  const set = (index: number, step: Partial<Step>) =>
    setDraft({ ...draft, steps: steps.map((item, i) => (i === index ? { ...item, ...step } : item)) })
  const valid = draft.name.trim() && steps.every((step) => step.type === "approve" || step.text.trim()) && (!draft.schedule || draft.schedule.days.length)
  const close = () => {
    if (draft === initial || confirm("저장하지 않은 내용이 사라져요. 닫을까요?")) onClose()
  }
  async function save() {
    if (!valid || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const { id, name, schedule, quiet } = draft
      onSaved(await agentApi<Flows>(id ? `flows/${id}` : "flows", id ? "PATCH" : "POST", { name, steps, schedule, quiet }))
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  const title = draft.id ? "업무 편집" : "새 업무"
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
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="예: 주간 요약" autoFocus />
        </label>
        {steps.map((step, i) => (
          <fieldset key={i} className="flow-step">
            <legend>{i + 1}단계</legend>
            <div className="flow-step-head">
              <select value={step.type} disabled={i === 0} aria-label={`${i + 1}단계 종류`} onChange={(e) => set(i, { type: e.target.value as Step["type"] })}>
                {[...new Set([step.type, ...allowed(steps[i - 1]?.type)])].map((type) => (
                  <option key={type} value={type}>
                    {STEPS[type].name}
                  </option>
                ))}
              </select>
              <small>{STEPS[step.type].help}</small>
              {i > 0 ? (
                <button type="button" className="btn ghost danger" onClick={() => setDraft({ ...draft, steps: steps.filter((_, at) => at !== i) })}>
                  빼기
                </button>
              ) : null}
            </div>
            {step.type === "approve" ? null : (
              <textarea
                value={step.text}
                onChange={(e) => set(i, { text: e.target.value })}
                rows={3}
                maxLength={8000}
                placeholder={STEPS[step.type].hint}
                aria-label={`${i + 1}단계 내용`}
              />
            )}
          </fieldset>
        ))}
        {steps.length < 10 ? (
          <div className="flow-step-head">
            {allowed(steps.at(-1)?.type).map((type) => (
              <button key={type} type="button" className="btn ghost" onClick={() => setDraft({ ...draft, steps: [...steps, { type, text: "" }] })}>
                + {STEPS[type].name}
              </button>
            ))}
          </div>
        ) : null}
        <ScheduleField schedule={draft.schedule} onChange={(schedule) => setDraft({ ...draft, schedule })} />
        <label className="flow-check">
          <input type="checkbox" checked={draft.quiet} onChange={(e) => setDraft({ ...draft, quiet: e.target.checked })} />
          알릴 것이 있을 때만 알림 보내기
        </label>
        {history.length ? (
          <label>
            이전 버전 불러오기
            <select
              value=""
              onChange={(e) => {
                const old = history.find((item) => item.version === Number(e.target.value))
                if (old) setDraft({ ...draft, name: old.name, steps: old.steps })
              }}
            >
              <option value="">선택하면 내용을 채워요. 저장해야 바뀌어요</option>
              {history.map((item) => (
                <option key={item.version} value={item.version}>
                  버전 {item.version} · {time(item.at)}까지 사용
                </option>
              ))}
            </select>
          </label>
        ) : null}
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
