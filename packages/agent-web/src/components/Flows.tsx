import { useEffect, useState } from "react"
import type { Flow, Flows, Run, Step } from "../../server/flows"
import type { Schedule, Wakes } from "../../server/schedule"
import { agentApi, recount } from "../agentApi"
import { useAgentData } from "../useAgentData"
import { time, when } from "../when"
import { FormDialog } from "./FormDialog"
import { ScheduleField } from "./ScheduleField"
import { Starters } from "./Starters"
import { WaitCard } from "./WaitCard"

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

/** Work in fixed steps: made here or suggested by the agent, started by hand or by a schedule. */
export function FlowPage() {
  const { data, setData, error, busy, run } = useAgentData<Flows>("flows", (now) =>
    now.runs.some((item) => !item.duty && item.state === "running"),
  )
  const [draft, setDraft] = useState<Draft>()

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
          <Starters title="이런 업무로 시작해 보세요" items={TEMPLATES} about={(item) => item.steps[0]!.text} onPick={setDraft} />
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
  const history = (initial as Partial<Flow>).history ?? []
  const steps = draft.steps
  const set = (index: number, step: Partial<Step>) =>
    setDraft({ ...draft, steps: steps.map((item, i) => (i === index ? { ...item, ...step } : item)) })
  const valid = draft.name.trim() && steps.every((step) => step.type === "approve" || step.text.trim()) && (!draft.schedule || draft.schedule.days.length)
  return (
    <FormDialog
      title={draft.id ? "업무 편집" : "새 업무"}
      changed={draft !== initial}
      valid={Boolean(valid)}
      onSave={async () => {
        const { id, name, schedule, quiet } = draft
        onSaved(await agentApi<Flows>(id ? `flows/${id}` : "flows", id ? "PATCH" : "POST", { name, steps, schedule, quiet }))
      }}
      onDelete={onDelete}
      onClose={onClose}
    >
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
    </FormDialog>
  )
}
