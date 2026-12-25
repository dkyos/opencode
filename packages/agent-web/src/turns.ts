import type { PermissionRequest, SessionInfo, SessionMessageAssistant, SessionMessageInfo, SessionMessageUser } from "@opencode/client"

type Part = SessionMessageAssistant["content"][number]
export type WorkPart = Exclude<Part, { type: "text" }>
export type Block =
  | { kind: "text"; key: string; text: string }
  /** Reasoning and tool calls between two texts, shown as one line that opens. */
  | { kind: "work"; key: string; parts: WorkPart[]; started: number; ended: number }

/** One reply. The server stores a message per model call; readers see everything up to their next message as one. */
export type Turn = { kind: "turn"; key: string; messages: SessionMessageAssistant[] }
export type Entry = Turn | { kind: "message"; key: string; message: SessionMessageInfo }

/** A message on its way: shown at once, until the server's own copy (same ID) arrives. */
export type Sending = {
  message: SessionMessageUser
  /** Unknown while its new chat is being created. */
  sessionID?: string
  /** Sent from a page without a chat, which shows the new one from then on. */
  fresh: boolean
  /** Waits for its turn instead of being read right away. */
  queued: boolean
  /** An edit or retry: this message and everything after it give way to the new one. */
  replaces?: string
}

export function withSending(messages: SessionMessageInfo[], sending?: Sending): SessionMessageInfo[] {
  if (!sending || sending.queued || messages.some((message) => message.id === sending.message.id)) return messages
  const cut = messages.findIndex((message) => message.id === sending.replaces)
  return [...(cut < 0 ? messages : messages.slice(0, cut)), sending.message]
}

export function groupTurns(messages: SessionMessageInfo[]) {
  const entries: Entry[] = []
  for (const message of messages) {
    const last = entries.at(-1)
    if (message.type !== "assistant") entries.push({ kind: "message", key: message.id, message })
    else if (last?.kind === "turn") last.messages.push(message)
    else entries.push({ kind: "turn", key: message.id, messages: [message] })
  }
  return entries
}

export function blocksOf(messages: SessionMessageAssistant[]) {
  const blocks: Block[] = []
  for (const message of messages)
    message.content.forEach((part, index) => {
      const last = blocks.at(-1)
      const key = `${message.id}:${index}`
      if (part.type === "text") {
        if (!part.text.trim()) return
        // The wait for the first word of the reply belongs to the work before it.
        if (last?.kind === "work" && index === 0) last.ended = Math.max(last.ended, message.time.firstToken ?? 0)
        blocks.push({ kind: "text", key, text: part.text })
        return
      }
      if (part.type === "reasoning" && !part.text.trim()) return
      const ended = part.time?.completed ?? message.time.completed ?? message.time.created
      if (last?.kind !== "work")
        return void blocks.push({ kind: "work", key, parts: [part], started: message.time.created, ended })
      last.parts.push(part)
      last.ended = Math.max(last.ended, ended)
    })
  return blocks
}

export function duration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}초`
  const rest = seconds % 60
  return `${Math.floor(seconds / 60)}분${rest ? ` ${rest}초` : ""}`
}

const PERSONAL = /pharm_(info|check)$/

/**
 * Warnings the medicine tools worded for this reply (domains/pharm). They are shown whatever the model wrote.
 * `missing` means such a tool ran and its warnings are not in the result, e.g. because a script kept only part of it.
 */
export function warningsOf(messages: SessionMessageAssistant[]) {
  const results = messages.flatMap((message) =>
    message.content.flatMap((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return []
      const inner = part.state.metadata?.toolCalls
      const names = [part.name, ...(Array.isArray(inner) ? inner.map((call) => String(Object(call).tool)) : [])]
      if (!names.some((name) => PERSONAL.test(name))) return []
      const text = part.state.content.map((item) => (item.type === "text" ? item.text : "")).join("\n")
      return [[...text.matchAll(/"must_say":\s*(\[(?:\s*"(?:[^"\\]|\\.)*"\s*,?)*\s*\])/g)].map((match) => match[1]!)]
    }),
  )
  return {
    lines: [...new Set(results.flat().flatMap((list) => JSON.parse(list) as string[]))],
    missing: results.some((lists) => lists.length === 0),
  }
}

export type Subagent = { session: SessionInfo; messages: SessionMessageInfo[]; permissions: PermissionRequest[] }

/** The child sessions the `subagent` calls of these messages started or continued, each once. */
export function subagentIDs(messages: SessionMessageAssistant[]) {
  return [
    ...new Set(
      messages.flatMap((message) =>
        message.content.flatMap((part) => {
          if (part.type !== "tool" || part.name !== "subagent" || part.state.status !== "completed") return []
          const id = part.state.metadata?.sessionID
          return typeof id === "string" ? [id] : []
        }),
      ),
    ),
  ]
}

/** Replies of the subagents these messages started, and of those they started in turn. */
export function delegated(messages: SessionMessageAssistant[], agents?: ReadonlyMap<string, Subagent>) {
  const seen = new Set<string>()
  const walk = (from: SessionMessageAssistant[]): SessionMessageAssistant[] =>
    subagentIDs(from).flatMap((id) => {
      const agent = agents?.get(id)
      if (!agent || seen.has(id)) return []
      seen.add(id)
      const replies = agent.messages.filter((message) => message.type === "assistant")
      return [...replies, ...walk(replies)]
    })
  return walk(messages)
}
