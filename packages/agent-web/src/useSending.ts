import { useEffect, useState } from "react"
import type { Unsent } from "./components/Composer"
import type { useConversation } from "./store"
import type { Sending } from "./turns"

/** The message on its way to the server, and the one that did not get there. */
export function useSending(sessionID: string | undefined, conversation: ReturnType<typeof useConversation>) {
  const [unsent, setUnsent] = useState<Unsent & { sessionID: string | undefined }>()
  const [sent, setSending] = useState<Sending>()
  const arrived = Boolean(
    sent && [...conversation.messages, ...conversation.queued].some((item) => item.id === sent.message.id),
  )
  // Not once the server has it, or an edit that drops the message later would bring it back.
  useEffect(() => {
    if (arrived) setSending(undefined)
  }, [arrived])
  // The new chat has opened: from here on the message belongs to it, and the start page is empty again.
  useEffect(() => {
    if (sessionID) setSending((now) => now && { ...now, fresh: false })
  }, [sessionID])
  const sending =
    sent && !arrived && (sessionID ? sent.sessionID === sessionID : sent.fresh) ? sent : undefined
  return { sending, setSending, unsent: unsent?.sessionID === sessionID ? unsent : undefined, setUnsent }
}
