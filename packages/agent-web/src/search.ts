/** A conversation the search found; without a message only its title matched. */
export type Found = { sessionID: string; title: string; messageID?: string; before: string; match: string; after: string }

/** Asks the gateway (server/search.ts). */
export async function searchChats(query: string): Promise<Found[]> {
  const res = await fetch(`/agent-api/search?q=${encodeURIComponent(query)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}
