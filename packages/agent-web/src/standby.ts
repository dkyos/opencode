type Input = {
  hidden: () => boolean
  /** Whether the server has anything running. */
  working: () => Promise<boolean>
  leave: () => void
  every: number
}

/**
 * Tells when a hidden page may let go of the server: nothing ran at two checks in a row, as a goal's review between two
 * runs counts as no work. Call the result whenever the page is hidden or shown.
 */
export function standby(input: Input) {
  let timer: ReturnType<typeof setTimeout> | undefined
  // Numbers the times the page was hidden: a check still on its way may belong to an earlier one.
  let round = 0
  const check = async (own: number, quiet: number) => {
    // Unknown counts as working: staying connected loses nothing.
    const working = await input.working().catch(() => true)
    if (own !== round) return
    if (!working && quiet > 0) return input.leave()
    timer = setTimeout(() => void check(own, working ? 0 : quiet + 1), input.every)
  }
  return () => {
    round++
    clearTimeout(timer)
    if (!input.hidden()) return
    const own = round
    timer = setTimeout(() => void check(own, 0), input.every)
  }
}
