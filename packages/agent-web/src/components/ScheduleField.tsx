import type { Schedule, Wakes } from "../../server/schedule"
import { DAYS } from "../when"

/** Whether something starts by itself, on which days and when. */
export function ScheduleField({ schedule, wakes, onChange }: {
  schedule: Schedule | null
  /** Hours at which the app wakes by itself. */
  wakes: Wakes
  onChange: (schedule: Schedule | null) => void
}) {
  return (
    <>
      <label className="flow-check">
        <input
          type="checkbox"
          checked={Boolean(schedule)}
          onChange={(e) => onChange(e.target.checked ? { days: [1, 2, 3, 4, 5], time: "09:00" } : null)}
        />
        예약 실행
      </label>
      {schedule ? (
        <div className="flow-step-head">
          {DAYS.map((name, day) => {
            const on = schedule.days.includes(day)
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                aria-label={`${name}요일`}
                className={`btn flow-day ${on ? "primary" : "ghost"}`}
                onClick={() => onChange({ ...schedule, days: on ? schedule.days.filter((d) => d !== day) : [...schedule.days, day].toSorted() })}
              >
                {name}
              </button>
            )
          })}
          <input type="time" required value={schedule.time} aria-label="시각" onChange={(e) => onChange({ ...schedule, time: e.target.value })} />
          <small className="field-hint">
            {wakes === "any"
              ? "앱이 꺼져 있어도 제시간에 시작해요. 몇 분 늦을 수 있어요."
              : wakes.length
              ? `${wakes.map((hour) => `${hour}시`).join(", ")}로 맞추면 제시간에 시작해요. 다른 시각은 늦게 시작할 수 있어요.`
              : "앱이 꺼져 있으면 다음에 앱을 열 때 시작해요."}
          </small>
        </div>
      ) : null}
    </>
  )
}
