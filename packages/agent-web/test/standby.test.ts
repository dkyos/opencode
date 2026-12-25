import { expect, test } from "bun:test"
import { standby } from "../src/standby"

const every = 10
const later = (checks: number) => Bun.sleep(checks * every + 60)

function page(answers: (boolean | Error)[], last: boolean) {
  const state = { hidden: true, left: 0, asked: 0 }
  const changed = standby({
    every,
    hidden: () => state.hidden,
    working: async () => {
      const answer = answers[state.asked++] ?? last
      if (answer instanceof Error) throw answer
      return answer
    },
    leave: () => state.left++,
  })
  return { state, changed }
}

test("leaves once after two quiet checks", async () => {
  const { state, changed } = page([], false)
  changed()
  await later(4)
  expect(state).toMatchObject({ left: 1, asked: 2 })
})

test("stays while something runs or the server does not answer", async () => {
  const running = page([], true)
  const failing = page([false, new Error("offline"), false, true], true)
  running.changed()
  failing.changed()
  await later(6)
  expect(running.state.left).toBe(0)
  expect(failing.state.left).toBe(0)
  expect(failing.state.asked).toBeGreaterThan(3)
  for (const each of [running, failing]) {
    each.state.hidden = false
    each.changed()
  }
})

test("a page shown again stays, even with a check on its way", async () => {
  const answer = Promise.withResolvers<boolean>()
  const state = { hidden: true, left: 0, asked: 0 }
  const changed = standby({
    every,
    hidden: () => state.hidden,
    working: () => (state.asked++ === 0 ? Promise.resolve(false) : answer.promise),
    leave: () => state.left++,
  })
  changed()
  await later(3)
  expect(state.asked).toBe(2)
  state.hidden = false
  changed()
  answer.resolve(false)
  await later(3)
  expect(state).toMatchObject({ left: 0, asked: 2 })
})
