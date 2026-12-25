import { useState } from "react"
import type { SessionMessageInfo } from "@opencode/client"
import { client, errorText } from "../api"
import { subagentState, type SubagentState } from "../subagents"
import type { Subagent } from "../turns"
import { groupTurns } from "../turns"
import { Chevron, MessageView, toolLabel, toolSummary, TurnView } from "./Message"

const STATES: Record<SubagentState, string> = { running: "진행 중", done: "완료", failed: "실패", stopped: "중지됨" }
const DOTS: Record<SubagentState, string> = { running: "running", done: "completed", failed: "error", stopped: "" }
const SPAWNED = /^You are a subagent spawned by another session\.\s*/
const NAMES: Record<string, string> = { general: "조사·작업", explore: "검색" }

/** What the subagent does right now, in the words of its newest step. */
function latestStep(agent: Subagent) {
  const parts = agent.messages.flatMap((message) => (message.type === "assistant" ? message.content : []))
  const tool = parts.findLast((part) => part.type === "tool")
  if (parts.at(-1)?.type === "text") return "결과를 정리하는 중"
  return tool ? [toolLabel(tool.name), toolSummary(tool)].filter(Boolean).join(" · ") : "시작하는 중"
}

export function SubagentCards({ agents, all }: { agents: Subagent[]; all?: ReadonlyMap<string, Subagent> }) {
  const [openID, setOpenID] = useState<string>()
  const open = agents.find((agent) => agent.session.id === openID)
  const running = agents.filter((agent) => subagentState(agent.session) === "running").length
  return (
    <div className="agents">
      <div className="agents-head">
        {running ? `서브에이전트 ${agents.length}개 중 ${running}개 진행 중` : `서브에이전트 ${agents.length}개`}
      </div>
      {agents.map((agent) => {
        const state = subagentState(agent.session)
        return (
          <button key={agent.session.id} className="agent-card" onClick={() => setOpenID(agent.session.id)}>
            <span className={`dot ${DOTS[state]}`} />
            <span className="agent-text">
              <span className="agent-title">{agent.session.title ?? "하위 작업"}</span>
              {state === "running" ? <small>{latestStep(agent)}</small> : null}
            </span>
            <span className={`agent-state ${state}`}>{STATES[state]}</span>
            <Chevron open={false} />
          </button>
        )
      })}
      {open ? <SubagentDialog agent={open} all={all} onClose={() => setOpenID(undefined)} /> : null}
    </div>
  )
}

function SubagentDialog({
  agent,
  all,
  onClose,
}: {
  agent: Subagent
  all?: ReadonlyMap<string, Subagent>
  onClose: () => void
}) {
  const [error, setError] = useState<string>()
  const state = subagentState(agent.session)
  const entries = groupTurns(
    agent.messages.flatMap((message): SessionMessageInfo[] => {
      if (message.type === "assistant") return [message]
      // The server's note to the model, put before the task.
      return message.type === "user" ? [{ ...message, text: message.text.replace(SPAWNED, "") }] : []
    }),
  )
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="modal agent-dialog" role="dialog" aria-modal="true" aria-label={agent.session.title ?? "하위 작업"}>
        <header className="modal-head">
          <h2>{agent.session.title ?? "하위 작업"}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기" autoFocus>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="agent-meta">
          <span className={`dot ${DOTS[state]}`} />
          <span>
            {STATES[state]} · {NAMES[agent.session.agent ?? ""] ?? agent.session.agent}
          </span>
          <span className="spacer" />
          {state === "running" ? (
            <button
              className="btn ghost"
              onClick={() =>
                void client.session.interrupt({ sessionID: agent.session.id }).catch((err) => setError(errorText(err)))
              }
            >
              중지
            </button>
          ) : null}
        </div>
        {error ? <div className="error-box">{error}</div> : null}
        <div className="agent-thread">
          {entries.map((entry) =>
            entry.kind === "turn" ? (
              <TurnView
                key={entry.key}
                messages={entry.messages}
                agents={all}
                live={state === "running" && entry === entries.at(-1)}
              />
            ) : (
              <MessageView key={entry.key} message={entry.message} />
            ),
          )}
        </div>
      </div>
    </div>
  )
}
