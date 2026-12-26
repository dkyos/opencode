import { useLayoutEffect, useRef, useState } from "react"
import { goToPlace, placeOf, readPlace, savePlace } from "./reading"
import type { useConversation } from "./store"
import { groupTurns } from "./turns"

/** Where in the conversation the reader is. `also` is what makes the thread longer besides its own messages. */
export function useReading(
  sessionID: string | undefined,
  conversation: ReturnType<typeof useConversation>,
  also: { subagents: unknown; sending: unknown },
) {
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  // Follow the stream while the reader is at the bottom; stop following once they scroll up.
  // Opening a conversation again returns to where it was being read, once its messages are there.
  const returning = useRef<string>(undefined)
  /** What was shown when older messages were asked for. */
  const growing = useRef<{ first: string | undefined; top: number; height: number }>(undefined)
  /** A message the search found, to be shown once its conversation is loaded. */
  const [jump, setJump] = useState<{ sessionID: string; messageID: string }>()
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !sessionID) return
    if (conversation.loaded === sessionID && returning.current === sessionID) {
      returning.current = undefined
      const place = placeOf(sessionID)
      if (place && goToPlace(el, place)) {
        pinned.current = false
        setAway(true)
      }
    }
    if (conversation.loaded === sessionID && jump?.sessionID === sessionID) {
      const key = groupTurns(conversation.messages).find((entry) =>
        entry.kind === "turn" ? entry.messages.some((m) => m.id === jump.messageID) : entry.key === jump.messageID,
      )?.key
      // Further back than what is loaded: this runs again with the page before.
      if (!key && conversation.older) {
        pinned.current = false
        return void conversation.loadOlder()
      }
      setJump(undefined)
      if (key && goToPlace(el, { key, offset: 24 })) {
        pinned.current = false
        setAway(true)
        el.querySelector(`[data-entry="${key}"]`)?.animate(
          [{ background: "var(--surface-muted)" }, { background: "transparent" }],
          { duration: 2000, easing: "ease-in" },
        )
      }
    }
    // Older messages came in above: what was being read stays where it is.
    const before = growing.current
    if (before && conversation.messages[0]?.id !== before.first) {
      growing.current = undefined
      el.scrollTop = before.top + el.scrollHeight - before.height
    }
    if (pinned.current) el.scrollTop = el.scrollHeight
  }, [jump, sessionID, conversation.loaded, conversation.messages, conversation.permissions, conversation.forms, also.subagents, also.sending])
  const [loadingOlder, setLoadingOlder] = useState(false)
  async function loadOlder() {
    const el = scroller.current
    if (!el) return
    pinned.current = false
    growing.current = { first: conversation.messages[0]?.id, top: el.scrollTop, height: el.scrollHeight }
    setLoadingOlder(true)
    await conversation.loadOlder()
    setLoadingOlder(false)
  }
  const placing = useRef<ReturnType<typeof setTimeout>>(undefined)
  function rememberPlace(el: HTMLElement) {
    clearTimeout(placing.current)
    if (!sessionID || conversation.loaded !== sessionID) return
    placing.current = setTimeout(() => el.isConnected && savePlace(sessionID, pinned.current ? undefined : readPlace(el)), 200)
  }

  // After the effect above, which must not take the place of the chat before for this one's.
  useLayoutEffect(() => {
    clearTimeout(placing.current)
    returning.current = sessionID
    growing.current = undefined
    pinned.current = true
    setAway(false)
  }, [sessionID])

  return {
    scroller,
    /** Not at the end of it. */
    away,
    loadingOlder,
    loadOlder,
    jumpTo: setJump,
    follow: () => void (pinned.current = true),
    onScroll(el: HTMLElement) {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      setAway(!pinned.current)
      rememberPlace(el)
    },
    toEnd: () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }),
  }
}
