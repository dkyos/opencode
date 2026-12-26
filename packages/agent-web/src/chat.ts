import type { ModelRef, SessionInfo, SessionMessageAssistant, SessionMessageUser } from "@opencode/client"
import { Identifier } from "@opencode/schema/identifier"
import { writeTerms, type Terms } from "../plugin/terms"
import { client, errorText } from "./api"
import type { Attachment, Unsent } from "./components/Composer"
import { isGoalStart, type MessageActions } from "./components/Message"
import { sendGoal } from "./goal"
import { siteConfig, type useConversation } from "./store"
import type { Sending } from "./turns"
import type { useSending } from "./useSending"

/** What the user asks of the chat that is open, or of a new one. Each shows its own failure. */
export function chatActions(options: {
  sessionID: string | undefined
  /** Of the open chat. */
  title: string | undefined
  conversation: ReturnType<typeof useConversation>
  sessions: readonly SessionInfo[]
  /** For a new chat: its model, whether it may search the web, and the project's folder. */
  model: ModelRef | undefined
  search: boolean
  directory: string | undefined
  /** What the next message sets a goal with, when it does. */
  goal: Omit<Terms, "text"> | undefined
  onGoal: () => void
  sending: ReturnType<typeof useSending>
  /** Keeps the end of the chat in view. */
  follow: () => void
  go: (id?: string) => void
  reloadSessions: () => Promise<unknown>
  setError: (error?: string) => void
}) {
  const { sessionID, conversation, go, reloadSessions, setError } = options
  const { setSending, setUnsent } = options.sending

  /** Shows a message before the server knows it. */
  function announce(text: string, files: ReadonlyArray<{ uri: string; name?: string }>, replaces?: string, later?: boolean): Sending {
    options.follow()
    const next: Sending = {
      message: {
        id: `msg_${Identifier.ascending()}`,
        type: "user",
        time: { created: Date.now() },
        text,
        files: files.map((file) => {
          const [, mime = "", data = ""] = file.uri.match(/^data:([^;,]*)[^,]*,(.*)$/s) ?? []
          return { mime, data, name: file.name, source: { type: "inline" } }
        }),
      },
      sessionID,
      fresh: !sessionID,
      queued: Boolean(sessionID && conversation.busy),
      later,
      replaces,
    }
    setSending(next)
    return next
  }

  async function prompt(
    id: string,
    { message, queued, later }: Sending,
    files: ReadonlyArray<{ uri: string; name?: string }>,
  ) {
    conversation.setBusy(true)
    await client.session.prompt({
      sessionID: id,
      id: message.id,
      text: message.text,
      delivery: queued && later ? "queue" : undefined,
      files: files.length ? files.map((file) => ({ uri: file.uri, name: file.name })) : undefined,
    })
  }

  async function send(text: string, files: Attachment[], later?: boolean) {
    setError(undefined)
    setUnsent(undefined)
    if (options.goal) return startGoal(options.goal, text, files)
    const wasBusy = Boolean(sessionID && conversation.busy)
    let id = sessionID
    const next = announce(text, files, undefined, later)
    try {
      if (!id) {
        id = await createChat()
        setSending((now) => now && { ...now, sessionID: id })
        go(id)
        void reloadSessions()
      }
      await prompt(id, next, files)
    } catch (err) {
      failed(err, wasBusy, { text, files, sessionID: id })
    }
  }

  async function createChat(title?: string) {
    // Asked for now, not taken from what is loaded so far: without it the chat would work in a folder nobody saves.
    const directory = options.directory ?? (await siteConfig()).workspace
    const created = await client.session.create({ title, model: options.model, location: directory ? { directory } : undefined })
    if (!options.search) await setSearch(created.id, false, created.permissions ?? [])
    return created.id
  }

  /** The agent works on until a reviewer finds the goal met. */
  async function startGoal(terms: Omit<Terms, "text">, text: string, files: Attachment[]) {
    const wasBusy = Boolean(sessionID && conversation.busy)
    let id = sessionID
    try {
      if (files.length) throw new Error("목표에는 파일을 붙일 수 없어요. 파일은 먼저 메시지로 보내 주세요.")
      // The server would name the chat after the terms too.
      const own = terms.check?.trim() || terms.budget
      id ??= await createChat(own ? text.replace(/\s+/g, " ").trim().slice(0, 60) : undefined)
      await sendGoal(id, writeTerms({ ...terms, text }))
      options.onGoal()
      if (id === sessionID) return
      go(id)
      void reloadSessions()
    } catch (err) {
      failed(err, wasBusy, { text, files, sessionID })
      if (id !== sessionID) await client.session.remove({ sessionID: id! }).catch(() => {})
    }
  }

  /** The message goes back into the composer. An agent that was working still is: only the server knows better. */
  function failed(err: unknown, wasBusy: boolean, message: Unsent & { sessionID: string | undefined }) {
    setSending(undefined)
    conversation.setBusy(wasBusy)
    void conversation.reload(true)
    setUnsent(message)
    setError(errorText(err))
  }

  /** Drops `from` and everything after it (files the agent changed stay as they are), then asks again. */
  async function rewind(from: SessionMessageUser, text: string) {
    if (!sessionID) return
    setError(undefined)
    setUnsent(undefined)
    const files = (from.files ?? []).map((file) => ({ uri: `data:${file.mime};base64,${file.data}`, name: file.name }))
    const next = announce(text, files, from.id)
    try {
      // Staged only: the server drops the old messages together with accepting the new one, never without it.
      await client.session.revert.stage({ sessionID, messageID: from.id, files: false })
      await prompt(sessionID, next, files)
    } catch (err) {
      // Refused while a run is on, i.e. when the prompt did arrive and only its response was lost.
      await client.session.revert.clear({ sessionID }).catch(() => {})
      failed(err, false, {
        sessionID,
        text,
        files: files.map((file, i) => ({
          id: crypto.randomUUID(),
          name: file.name ?? "첨부 파일",
          mime: from.files![i]!.mime,
          uri: file.uri,
          size: Math.floor(from.files![i]!.data.length * 0.75),
        })),
      })
    }
  }

  async function fork(reply: SessionMessageAssistant) {
    if (!sessionID) return
    try {
      const index = conversation.messages.findIndex((m) => m.id === reply.id)
      const next = conversation.messages.slice(index + 1).find((m) => m.type === "user" || isGoalStart(m))
      const created = await client.session.fork({ sessionID, before: next?.id })
      // The server names it "… (fork #1)".
      const base = (options.title ?? "대화").replace(/ \(갈래 \d+\)$/, "")
      const count = options.sessions.filter((s) => s.title?.startsWith(`${base} (갈래 `)).length
      await client.session.update({ sessionID: created.id, title: `${base} (갈래 ${count + 1})` })
      await reloadSessions()
      go(created.id)
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function stop() {
    if (!sessionID) return
    try {
      await client.session.interrupt({ sessionID })
    } catch (err) {
      setError(errorText(err))
    }
  }

  const messages: MessageActions = {
    enabled: !conversation.busy,
    onEdit: (message, text) => void rewind(message, text),
    onRetry: (message: SessionMessageAssistant) => {
      const index = conversation.messages.findIndex((m) => m.id === message.id)
      const asked = conversation.messages
        .slice(0, index)
        .reverse()
        .find((m) => m.type === "user" || isGoalStart(m))
      if (asked?.type === "user") void rewind(asked, asked.text)
    },
    onFork: (message) => void fork(message),
  }

  return { send, stop, messages }
}

/** Web search is on unless the session denies the tool. */
export async function setSearch(id: string, on: boolean, current: ReadonlyArray<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>) {
  const rest = current.filter((rule) => rule.action !== "websearch")
  await client.session.update({
    sessionID: id,
    permissions: on ? rest : [...rest, { action: "websearch", resource: "*", effect: "deny" }],
  })
}
