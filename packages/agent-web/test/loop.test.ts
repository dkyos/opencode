import { expect, test } from "bun:test"
import { createBudget, createRepeats, stable } from "../plugin"
import { loopConfig } from "../server/loop"
import { errorsOf } from "../src/turns"
import type { SessionMessageAssistant } from "@opencode/client"

test("a call is refused once it gave the same result three times", () => {
  const repeats = createRepeats()
  for (let i = 0; i < 3; i++) {
    expect(repeats.blocked("read a")).toBe(false)
    repeats.record("read a", "same")
  }
  expect(repeats.blocked("read a")).toBe(true)
  expect(repeats.blocked("read b")).toBe(false)
})

test("two calls taking turns are a loop too", () => {
  const repeats = createRepeats()
  for (let i = 0; i < 3; i++) for (const call of ["a", "b"]) repeats.record(call, "same")
  expect([repeats.blocked("a"), repeats.blocked("b")]).toEqual([false, true])
  repeats.record("a", "same")
  expect(repeats.blocked("a")).toBe(true)
})

test("something new in between, or a changing result, is no loop", () => {
  const edits = createRepeats()
  for (let i = 0; i < 6; i++) {
    edits.record("run tests", "1 failed")
    edits.record(`edit ${i}`, "ok")
  }
  expect(edits.blocked("run tests")).toBe(false)
  const polling = createRepeats()
  for (let i = 0; i < 6; i++) polling.record("status", `${i}%`)
  expect(polling.blocked("status")).toBe(false)
})

test("key order does not make two calls different", () => {
  expect(stable({ a: 1, b: { c: 2, d: [3] } })).toBe(stable({ b: { d: [3], c: 2 }, a: 1 }))
})

test("the budget asks once to wrap up, then stops a model that goes on", () => {
  const budget = createBudget(1)
  expect(budget.step()).toBeUndefined()
  budget.add(0.8)
  expect([budget.step(), budget.step(), budget.exceeded()]).toEqual(["wrap-up", undefined, false])
  budget.add(0.2)
  expect(budget.exceeded()).toBe(true)
  expect([1, 2, 3, 4].map(() => budget.step())).toEqual([undefined, undefined, undefined, "stop"])
  const none = createBudget(0)
  none.add(100)
  expect([none.exceeded(), none.step()]).toEqual([false, undefined])
})

test("a mistyped setting keeps the limits, 0 turns them off", () => {
  expect(loopConfig("/p", { AGENT_STEPS: "many", AGENT_BUDGET_USD: "-1" })).toEqual(loopConfig("/p", {}))
  expect(loopConfig("/p", { AGENT_STEPS: "0", AGENT_BUDGET_USD: "0", AUTO_MODELS: "" })).toEqual({
    permissions: expect.arrayContaining([{ action: "openwiki_trash_page", resource: "*", effect: "ask" }]),
    policies: expect.arrayContaining([
      { action: "experimental.tool.auto", resource: "openwiki_trash_page:*", effect: "deny" },
    ]),
    plugins: [{ package: "/p", options: { budget: 0 } }],
  })
})

test("with a connection gateway opencode signs its calls and leaves the asking to it", () => {
  const config = loopConfig("/p", { AGENT_STEPS: "0", AUTO_MODELS: "", CONNECT_URL: "https://connect.example.com" })
  expect(config).toEqual({
    identities: { connect: expect.objectContaining({ type: "command" }) },
    plugins: [{ package: "/p", options: { budget: 1, connect: "https://connect.example.com" } }],
  })
})

test("a step cut off by a restart is no error once the reply went on", () => {
  const cut = { error: { type: "aborted", message: "Step interrupted" } } as SessionMessageAssistant
  const done = {} as SessionMessageAssistant
  expect(errorsOf([cut, done])).toEqual([])
  expect(errorsOf([done, cut])).toEqual(["Step interrupted"])
})
