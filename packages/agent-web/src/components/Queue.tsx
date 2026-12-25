import { useState } from "react"
import type { SessionInboxUser } from "@opencode/client"
import { client, errorText } from "../api"

/** Messages waiting for the agent: read at its next step, or after its reply when queued. */
export function Queue({ items, sending, onChange }: { items: SessionInboxUser[]; sending?: string; onChange: () => void }) {
  const [error, setError] = useState<string>()
  const run = (action: Promise<unknown>) =>
    void action.then(
      () => (setError(undefined), onChange()),
      (err) => setError(errorText(err)),
    )
  return (
    <div className="queue" aria-label="대기 중인 메시지">
      {items.map((item) => (
        <div key={item.id} className="queue-item">
          <span className="queue-text">{item.payload.text || "첨부 파일"}</span>
          {item.delivery === "queue" ? (
            <button
              className="btn ghost"
              title="지금 하는 작업에 끼워 넣기"
              onClick={() => run(client.session.inbox.update({ sessionID: item.sessionID, inboxID: item.id, delivery: "steer" }))}
            >
              바로 반영
            </button>
          ) : (
            <small>곧 반영돼요</small>
          )}
          <button
            className="icon-btn"
            title="보내지 않기"
            aria-label="대기 메시지 취소"
            onClick={() => run(client.session.inbox.cancel({ sessionID: item.sessionID, inboxID: item.id }))}
          >
            ×
          </button>
        </div>
      ))}
      {sending !== undefined ? (
        <div className="queue-item">
          <span className="queue-text">{sending || "첨부 파일"}</span>
          <small>보내는 중</small>
        </div>
      ) : null}
      {error ? <div className="error-box">{error}</div> : null}
    </div>
  )
}
