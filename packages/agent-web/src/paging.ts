import type { SessionMessageInfo } from "@opencode/client"

/** The most messages the API returns at once. */
export const PAGE = 200
type Page = { data: ReadonlyArray<SessionMessageInfo>; cursor: { next?: string | null } }
export const following = (page: Page) => (page.data.length < PAGE ? undefined : (page.cursor.next ?? undefined))

/** The newest page (newest first) in place of what it covers; messages loaded before it stay. */
export function withNewest(prev: { messages: SessionMessageInfo[]; older?: string }, page: Page) {
  const newest = page.data.toReversed()
  const start = prev.messages.findIndex((message) => message.id === newest[0]?.id)
  if (start <= 0) return { messages: newest, older: following(page) }
  return { messages: [...prev.messages.slice(0, start), ...newest], older: prev.older }
}
