import { useState } from "react"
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
  return (
    <div className="queue" aria-label="목표">
      <div className={`queue-item goal ${goal.status}`}>
        <div className="queue-text" title={[goal.objective, reason].filter(Boolean).join("\n")}>
          <strong>{STATUS[goal.status]}</strong> {goal.objective}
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
