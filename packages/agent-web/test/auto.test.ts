import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openLog } from "../plugin/auto/log"
import {
  choose,
  featuresOf,
  isGreeting,
  pick,
  POLICY,
  readingOf,
  scoreOf,
  worthMoving,
  type Candidate,
} from "../plugin/auto/policy"
import { stepsOf } from "../server/auto"
import { loopConfig } from "../server/loop"

const tier = (text: string) => choose(scoreOf(featuresOf(text)), undefined, 0.5).tier
const price = (input: number, output: number, cached: number) => ({ input, output, cached })
const model = (
  id: string,
  tier: Candidate["tier"],
  cost: Candidate["price"],
  input = ["text", "image"],
): Candidate => ({ id, tier, price: cost, context: 100_000, input })
const models = [
  model("lite", "fast", price(0.3, 2.5, 0.03)),
  model("mid", "balanced", price(1.5, 7.5, 0.075)),
  model("top", "strong", price(3, 15, 0.15)),
]
const needs = { context: 1000, input: new Set<string>(), resting: new Set<string>() }

test("the rules alone separate easy requests from hard ones", () => {
  expect(tier("사과를 영어로 번역해줘")).toBe("fast")
  expect(tier("로그인 오류를 고쳐줘")).toBe("balanced")
  expect(tier("결제 시스템 아키텍처를 깊게 분석하고 설계해서 구현해줘")).toBe("strong")
  expect([isGreeting("안녕하세요!"), isGreeting("안녕하세요 결제가 안 돼요")]).toEqual([true, false])
})

test("the fast model's reading outweighs the rules, and only a clear digit counts", () => {
  expect([readingOf("3"), readingOf("등급: 2"), readingOf("I can't rate this"), readingOf("")]).toEqual([
    0.9,
    0.5,
    undefined,
    undefined,
  ])
  expect(choose(0.2, 0.9, 0.5).tier).toBe("balanced")
  expect(choose(0.4, 0.9, 0.5).tier).toBe("strong")
})

test("exploring happens only next to a bound, with its probability kept", () => {
  const near = POLICY.bounds[0] + 0.01
  expect(choose(near, undefined, 0.5)).toMatchObject({
    tier: "balanced",
    propensity: 1 - POLICY.explore,
    explored: false,
  })
  expect(choose(near, undefined, 0)).toMatchObject({ tier: "fast", propensity: POLICY.explore, explored: true })
  expect(choose(0.5, undefined, 0)).toMatchObject({ tier: "balanced", propensity: 1, explored: false })
})

test("a cheaper model that has to read a long conversation again is not cheaper", () => {
  const [, mid, top] = models.map((item) => item.price)
  expect(worthMoving(top!, mid!, { context: 200_000, output: 200, steps: 1 })).toBe(false)
  expect(worthMoving(top!, mid!, { context: 5_000, output: 1_000, steps: 3 })).toBe(true)
})

test("a resting, full or deaf model is passed over, the stronger neighbour first", () => {
  expect(pick(models, "balanced", needs)?.id).toBe("mid")
  expect(pick(models, "balanced", { ...needs, resting: new Set(["mid"]) })?.id).toBe("top")
  expect(pick(models, "strong", { ...needs, resting: new Set(["top"]) })?.id).toBe("mid")
  const hearing = [model("lite", "fast", price(1, 1, 1), ["text", "audio"]), ...models.slice(1)]
  expect(pick(hearing, "strong", { ...needs, input: new Set(["audio"]) })?.id).toBe("lite")
  expect(pick(models, "fast", { ...needs, resting: new Set(models.map((item) => item.id)) })?.id).toBe("lite")
})

test("the log is read back by session and by message", () => {
  const path = join(mkdtempSync(join(tmpdir(), "auto-")), "agent-auto.db")
  const log = openLog(path)
  const turn = log.addTurn({
    session_id: "child",
    root_id: "root",
    agent: "general",
    policy: 1,
    started: 1,
    features: "{}",
    tier: "strong",
    propensity: 1,
    explored: 0,
    reason: "r",
    request: "h",
  })
  const step = log.addStep({
    turn_id: turn,
    session_id: "child",
    root_id: "root",
    number: 1,
    model: "top",
    tier: "strong",
    reason: "어려운 요청이에요",
    context: 0,
    started: 1,
  })
  expect(stepsOf(path, "root")).toEqual({})
  log.setStep(step, { message_id: "msg_1" })
  expect(stepsOf(path, "root")).toEqual({ msg_1: { tier: "strong", reason: "어려운 요청이에요" } })
  expect(log.last("child")).toMatchObject({
    turn: { id: turn, tier: "strong", hash: "h", message: "msg_1" },
    steps: [{ model: "top" }],
  })
  expect(log.last("other")).toBeUndefined()
  log.close()
})

test("Auto is an alias of the fast model and can be left out", () => {
  expect(loopConfig("/p", { AUTO_MODELS: "vendor/org/a, b,c" })).toMatchObject({
    providers: { vendor: { models: { auto: { modelID: "org/a" } } } },
    plugins: [{ options: { auto: { provider: "vendor", models: ["org/a", "b", "c"] } } }],
  })
  expect(loopConfig("/p", { AUTO_MODELS: "" })).not.toHaveProperty("providers")
})
