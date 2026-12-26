import type { useConversation } from "../store"
import { groupTurns, withSending, type Entry, type Sending, type Subagent } from "../turns"
import type { useReading } from "../useReading"
import { isGoalStart, MessageView, Thinking, TurnView, type MessageActions } from "./Message"
import { PermissionPrompt } from "./Permission"
import { QuestionCard } from "./Question"

/** What came before a reply was the user setting a goal. */
const isGoalEntry = (entry: Entry | undefined) => entry?.kind === "message" && isGoalStart(entry.message)

/** The messages of a chat, and at its end what the agent waits for. */
export function Thread({ conversation, reading, sending, subagents, directory, actions, error }: {
  conversation: ReturnType<typeof useConversation>
  reading: ReturnType<typeof useReading>
  sending: Sending | undefined
  subagents: ReadonlyMap<string, Subagent>
  directory: string | undefined
  actions: MessageActions
  error: string | undefined
}) {
  const visible = withSending(conversation.messages, sending).filter(
    (m) => m.type === "user" || m.type === "assistant" || m.type === "shell" || m.type === "compaction" || isGoalStart(m),
  )
  const last = visible[visible.length - 1]
  const waiting =
    (conversation.busy || Boolean(sending)) &&
    conversation.forms.length === 0 &&
    (!last || last.type === "user" || last.type === "synthetic")
  const entries = groupTurns(visible)
  const lastTurn = entries.findLast((entry) => entry.kind === "turn")
  return (
    <div
      className="scroller"
      ref={reading.scroller}
      onScroll={(e) => reading.onScroll(e.currentTarget)}
    >
      <div className="thread">
        {conversation.older ? (
          <button className="btn ghost older" onClick={() => void reading.loadOlder()} disabled={reading.loadingOlder}>
            {reading.loadingOlder ? "불러오는 중…" : "이전 메시지 더 보기"}
          </button>
        ) : null}
        {entries.map((entry, i) => (
          <div key={entry.key} data-entry={entry.key}>
            {entry.kind === "turn" ? (
              <TurnView
                messages={entry.messages}
                live={conversation.busy && entry === entries.at(-1)}
                // A goal is no message to ask again: regenerating would drop what came before it.
                last={entry === lastTurn && !isGoalEntry(entries[i - 1])}
                actions={actions}
                agents={subagents}
              />
            ) : (
              <MessageView message={entry.message} actions={actions} />
            )}
          </div>
        ))}
        {waiting ? (
          <div className="row assistant">
            <Thinking />
          </div>
        ) : null}
        {/* A subagent waits for its permissions just the same, but nobody has its thread open. */}
        {[...conversation.permissions, ...[...subagents.values()].flatMap((agent) => agent.permissions)].map(
          (request) => (
            <PermissionPrompt key={request.id} request={request} />
          ),
        )}
        {conversation.forms.map((form) => (
          <QuestionCard key={form.id} form={form} directory={directory} />
        ))}
        {error ? <div className="error-box">{error}</div> : null}
      </div>
    </div>
  )
}
