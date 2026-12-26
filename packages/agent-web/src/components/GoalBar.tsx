import { useState } from "react"
import { readTerms, type Terms } from "../../plugin/terms"
import { errorText } from "../api"
import { goalReason, sendGoal, type GoalControl, type GoalState } from "../goal"

const STATUS = { active: "목표 진행 중", paused: "목표 멈춤", complete: "목표 달성" }

/** The conversation's goal above the composer, with why it last changed. */
export function GoalBar({ sessionID, goal }: { sessionID: string; goal: GoalState }) {
  const [error, setError] = useState<string>()
  const run = (control: GoalControl) =>
    void sendGoal(sessionID, control).then(
      () => setError(undefined),
      (err) => setError(errorText(err)),
    )
  const reason = goalReason(goal.reason)
  const { text, check, budget } = readTerms(goal.objective)
  const terms = [check && `확인 명령: ${check}`, budget && `예산: $${budget}`].filter(Boolean).join(" · ")
  return (
    <div className="queue" aria-label="목표">
      <div className={`queue-item goal ${goal.status}`}>
        <div className="queue-text" title={[text, terms, reason].filter(Boolean).join("\n")}>
          <strong>{STATUS[goal.status]}</strong> {text}
          {terms ? <div className="goal-reason">{terms}</div> : null}
          {reason ? <div className="goal-reason">{reason}</div> : null}
        </div>
        {goal.status === "active" && goal.rounds > 0 ? <small>{goal.rounds}번째 이어서</small> : null}
        {goal.status === "active" ? (
          <button className="btn ghost" title="지금 하는 답변까지만 하기" onClick={() => run("pause")}>
            멈춤
          </button>
        ) : null}
        {goal.status === "paused" ? (
          <button className="btn ghost" onClick={() => run("resume")}>
            계속
          </button>
        ) : null}
        <button className="icon-btn" title="목표 지우기" aria-label="목표 지우기" onClick={() => run("clear")}>
          ×
        </button>
      </div>
      {error ? <div className="error-box">{error}</div> : null}
    </div>
  )
}

const BUDGETS = [1, 3, 5, 10]

/** Above the composer while a goal is written: what has to succeed before it counts as met, and what it may cost. */
export function GoalTerms({ terms, onChange }: { terms: Omit<Terms, "text">; onChange: (terms: Omit<Terms, "text">) => void }) {
  return (
    <div className="goal-terms">
      <label className="goal-check">
        확인 명령
        <input
          value={terms.check ?? ""}
          onChange={(e) => onChange({ ...terms, check: e.target.value })}
          placeholder="선택 · 예: bun test"
          title="끝났는지 검토할 때마다 프로젝트 폴더에서 실행해요. 실패하면 이어서 고쳐요 (최대 5분)."
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </label>
      <label>
        예산
        <select
          value={terms.budget ?? ""}
          onChange={(e) => onChange({ ...terms, budget: Number(e.target.value) || undefined })}
          title="다 쓰면 하던 일을 정리하고 멈춰요."
        >
          <option value="">기본</option>
          {BUDGETS.map((dollars) => (
            <option key={dollars} value={dollars}>
              ${dollars}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
