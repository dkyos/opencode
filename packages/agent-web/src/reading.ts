// Where each conversation was being read: the first entry showing and how far its top is from the pane's top. Pixels
// alone would drift, since text size, window width and late images change what is above.
export type Place = { key: string; offset: number }

const KEY = "agent.reading"
const LIMIT = 50

function all(): [string, Place][] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

export const placeOf = (sessionID: string) => all().find(([id]) => id === sessionID)?.[1]

/** No place means the end: that conversation opens on its newest reply. */
export function savePlace(sessionID: string, place: Place | undefined) {
  const rest = all().filter(([id]) => id !== sessionID)
  try {
    localStorage.setItem(KEY, JSON.stringify(place ? [[sessionID, place], ...rest].slice(0, LIMIT) : rest))
  } catch {
    // Storage can be unavailable (private mode): conversations then open at their end.
  }
}

export function readPlace(pane: HTMLElement): Place | undefined {
  const top = pane.getBoundingClientRect().top
  const entry = [...pane.querySelectorAll<HTMLElement>("[data-entry]")].find(
    (element) => element.getBoundingClientRect().bottom > top + 1,
  )
  return entry && { key: entry.dataset.entry!, offset: Math.round(entry.getBoundingClientRect().top - top) }
}

export function goToPlace(pane: HTMLElement, place: Place) {
  const entry = [...pane.querySelectorAll<HTMLElement>("[data-entry]")].find((item) => item.dataset.entry === place.key)
  if (!entry) return false
  pane.scrollTop += entry.getBoundingClientRect().top - pane.getBoundingClientRect().top - place.offset
  return true
}
