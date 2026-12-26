import type { Schedule } from "../server/schedule"

export const DAYS = ["일", "월", "화", "수", "목", "금", "토"]
export const when = (schedule: Schedule) =>
  `${schedule.days.length === 7 ? "매일" : schedule.days.map((day) => DAYS[day]).join("·")} ${schedule.time}`
export const time = (at: number) => new Date(at).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })
