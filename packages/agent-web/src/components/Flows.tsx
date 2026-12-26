import { useCallback, useEffect, useState } from "react"
import type { Flow, Flows, Run, Schedule, Step, Wakes } from "../../server/flows"
import { agentApi, recount } from "../agentApi"
import { errorText } from "../api"
import { plain } from "../plain"
import { Markdown } from "./Markdown"

export const DAYS = ["일", "월", "화", "수", "목", "금", "토"]
const STEPS: Record<Step["type"], { name: string; help: string; hint: string }> = {
  agent: { name: "에이전트", help: "자료를 읽고 결과를 써요", hint: "예: 이번 주 위키에서 바뀐 내용을 요약해 줘" },
  check: { name: "검사", help: "다른 에이전트가 앞 단계의 결과를 확인해요", hint: "예: 모든 수치에 출처가 있다" },
  approve: { name: "승인", help: "내가 확인할 때까지 기다려요", hint: "" },
  write: { name: "실행", help: "승인한 내용을 그대로 옮겨 써요", hint: "예: 승인된 요약을 위키 ‘주간 보고’에 올려 줘" },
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
  useEffect(recount, [waiting.length])
  return (
    <section className="page">
      <div className="page-inner">
        <header className="page-head">
          <h1>반복 업무</h1>
          <button className="btn primary" disabled={!data} onClick={() => setDraft(EMPTY)}>
            + 새 업무
          </button>
        </header>
        <p className="page-lead">
          늘 같은 순서로 하는 일이에요. 쓰기 전에는 항상 승인을 받아요.
          {data ? <span className="page-cost">오늘 ${data.spent.toFixed(2)} 사용 · 한도 ${data.limit}</span> : null}
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        {waiting.length ? <h2 className="flow-head">확인할 일 {waiting.length}개</h2> : null}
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
          wakes={data?.wakes ?? []}
          onDelete={
            data?.flows.some((flow) => flow.id === draft.id)
              ? () => {
                  if (!confirm(`'${draft.name}' 업무를 삭제할까요? 실행 기록은 남아요.`)) return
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

/** A result that waits: approve it, say what to change, or refuse it. */
export function WaitCard({ run, from, busy, onDecide }: {
  run: Pick<Run, "name" | "session" | "output" | "steps" | "step">
  /** The agent that asks. */
  from?: string
  busy: boolean
  onDecide: (body: { action: "approve" | "revise" | "stop"; text?: string }) => void
}) {
  const [text, setText] = useState("")
  const [mode, setMode] = useState<"revise" | "stop">()
  const [all, setAll] = useState(false)
  const next = run.steps[run.step + 1]?.text
  return (
    <article className="ask">
      <p className="ask-from">승인 요청{from ? ` · ${from}` : ""}</p>
      <h3>{plain(run.name)}</h3>
      <p className="ask-next">
        <strong>승인하면</strong> {next ? plain(next) : "여기서 끝나요."}
      </p>
      <div className={`ask-output${all ? "" : " cut"}`}>
        <Markdown text={run.output} />
      </div>
      <div className="ask-links">
        <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "접기" : "전체 보기"}
        </button>
        <a className="link" href={`#/s/${run.session}`}>
          작업한 대화 보기
        </a>
      </div>
      {mode ? (
        <form
          className="ask-reply"
          onSubmit={(e) => {
            e.preventDefault()
            onDecide({ action: mode, text })
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={2000}
            autoFocus
            placeholder={mode === "revise" ? "어떻게 고칠까요?" : "거절하는 이유를 적으면 다음에 반영해요 (선택)"}
            aria-label={mode === "revise" ? "고칠 점" : "거절하는 이유"}
          />
          <div className="ask-actions">
            <button type="button" className="btn ghost" onClick={() => setMode(undefined)}>
              취소
            </button>
            <button className="btn primary" disabled={busy || (mode === "revise" && !text.trim())}>
              {mode === "revise" ? "수정 요청 보내기" : "거절하기"}
            </button>
          </div>
        </form>
      ) : (
        <div className="ask-actions">
          <button className="btn ghost" disabled={busy} onClick={() => setMode("stop")}>
            거절
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => setMode("revise")}>
            수정 요청
          </button>
          <button className="btn primary" disabled={busy} onClick={() => onDecide({ action: "approve" })}>
            승인
          </button>
        </div>
      )}
    </article>
  )
}

export function ScheduleField({ schedule, wakes, onChange }: {
  schedule: Schedule | null
  /** Hours at which the app wakes by itself. */
  wakes: Wakes
  onChange: (schedule: Schedule | null) => void
}) {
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
          <small className="field-hint">
            {wakes === "any"
              ? "앱이 꺼져 있어도 제시간에 시작해요. 몇 분 늦을 수 있어요."
              : wakes.length
              ? `${wakes.map((hour) => `${hour}시`).join(", ")}로 맞추면 제시간에 시작해요. 다른 시각은 늦게 시작할 수 있어요.`
              : "앱이 꺼져 있으면 다음에 앱을 열 때 시작해요."}
          </small>
        </div>
      ) : null}
    </>
  )
}

function FlowCard({ flow, busy, onRun, onEdit }: {
  flow: Flow
  busy: boolean
  onRun: () => void
  onEdit: () => void
}) {
  return (
    <article className={`project-card style-card${flow.draft ? " on" : ""}`}>
      <header>
        <span className="project-name">{flow.name}</span>
        {flow.draft ? <small>에이전트의 제안</small> : null}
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

function FlowDialog({ initial, wakes, onSaved, onDelete, onClose }: {
  initial: Draft
  wakes: Wakes
  onSaved: (flows: Flows) => void
  onDelete?: () => void
  onClose: () => void
}) {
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
        <ScheduleField wakes={wakes} schedule={draft.schedule} onChange={(schedule) => setDraft({ ...draft, schedule })} />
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
