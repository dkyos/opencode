/** When work that repeats comes up, in the time zone of the app. */
import { Refused } from "./answers"

export const DAY = 24 * 60 * 60_000
/** Days of the week from Sunday, 0, and "HH:MM", in the time zone of the app. */
export type Schedule = { days: number[]; time: string }
/** Hours, or "any" time. */
export type Wakes = number[] | "any"

export function parseSchedule(input: unknown): Schedule | null {
  if (!input) return null
  const plan = Object(input) as Record<string, unknown>
  const days = [...new Set(Array.isArray(plan.days) ? plan.days : [])].filter(
    (day): day is number => Number.isInteger(day) && Number(day) >= 0 && Number(day) <= 6,
  )
  if (!days.length || typeof plan.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(plan.time))
    throw new Refused("예약할 요일과 시각을 골라 주세요.")
  return { days: days.toSorted(), time: plan.time }
}

/** Minutes the zone is ahead of UTC at that time. */
function ahead(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return Math.round((Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - at) / 60_000)
}

/** The last time the schedule came up until `now`. */
export function lastDue(schedule: Schedule, zone: string, now: number) {
  const [hour = 0, minute = 0] = schedule.time.split(":").map(Number)
  for (let back = 0; back < 8; back++) {
    const local = new Date(now + ahead(zone, now) * 60_000 - back * DAY)
    if (!schedule.days.includes(local.getUTCDay())) continue
    const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute)
    const at = wall - ahead(zone, wall - ahead(zone, wall) * 60_000) * 60_000
    if (at <= now) return at
  }
  return undefined
}

/** The next time it comes up after `now`. */
export function nextDue(schedule: Schedule, zone: string, now: number) {
  // In steps of half a day, in which it comes up once at most even when the clocks change.
  const times = Array.from({ length: 16 }, (_, i) => lastDue(schedule, zone, now + ((i + 1) * DAY) / 2))
  return times.find((at) => at !== undefined && at > now)
}

/** Counts days, so that two times are on the same one when it is equal. */
export const dayOf = (at: number, zone: string) => Math.floor((at + ahead(zone, at) * 60_000) / DAY)
