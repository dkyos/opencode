/**
 * Auto: answers each step with one of three models of the same provider.
 *
 * policy.ts decides, log.ts records. The picker's Auto entry is a config alias of the fast model (server/loop.ts), so
 * that is what answers when this plugin has not loaded yet or fails.
 */
import type { Plugin } from "@opencode/plugin"
import { join } from "node:path"
import { dataDir } from "../../server/state"
import { openLog, type StepRow } from "./log"
import {
  atLeast,
  atMost,
  choose,
  featuresOf,
  higher,
  isGreeting,
  pick,
  POLICY,
  READING_PROMPT,
  readingOf,
  scoreOf,
  TIERS,
  VERSION,
  worthMoving,
  type Candidate,
  type Choice,
  type Tier,
} from "./policy"

type Context = Parameters<Plugin.Plugin["setup"]>[0]
export const AUTO = "auto"
/** A top-level *.db of the data directory, so the gateway's backup copies it. */
export const LOG = "agent-auto.db"
const READING_MS = 2_500
const CHANGES = /^(edit|write|apply_patch|multiedit)$/

type Turn = {
  id: number
  started: number
  tier: Tier
  steps: number
  /** Steps the current model has answered. */
  held: number
  output: number
  toolCalls: number
  toolErrors: number
  failing: number
  changed: boolean
  raised: boolean
  lowered: boolean
  cost: number
  hash: string
  input: ReadonlySet<string>
  /** Its first reply: gone from the conversation once the user takes it back. */
  message?: string
  /** What the user did about it is known. */
  judged: boolean
  ended?: number
}
type State = {
  root: string
  turn?: Turn
  model?: Candidate
  /** The step being answered: its log row. */
  step?: { id: number; toolCalls: number; toolErrors: number }
  /** Set before each step and cleared by the first request for it, so its retries and side requests stay on its model. */
  due: boolean
  first: boolean
  /** A message from the user the agent has not turned to yet. */
  asked: boolean
  context: number
  /** The last step ended the reply, so a message read next is a request of its own although the session never went idle. */
  answered: boolean
  /** The user chose a model: what happens now is not Auto's to log. */
  away: boolean
}

export async function setupAuto(ctx: Context) {
  const options = Object(ctx.options.auto) as { provider?: string; models?: string[] }
  const { provider, models: ids } = options
  if (!provider || ids?.length !== TIERS.length) return
  const log = openLog(join(dataDir(), LOG))
  const states = new Map<string, State>()
  const resting = new Map<string, number>()
  let candidates: Candidate[] = []

  const warn = (what: string) => (err: unknown) =>
    console.error(`agent-web.auto: ${what}: ${err instanceof Error ? err.message : err}`)
  /** The log must never cost the user a reply. */
  const record = <T>(write: () => T) => {
    try {
      return write()
    } catch (err) {
      warn("log")(err)
      return undefined
    }
  }

  await ctx.model.transform((editor) => {
    const found = ids.map((id) => editor.get(provider, id))
    // Without all three, Auto stays what it is without this plugin: the fast model.
    candidates = []
    if (found.some((model) => !model)) return
    candidates = found.map((model, i) => ({
      id: ids[i]!,
      tier: TIERS[i]!,
      price: {
        input: model!.cost[0]?.input ?? 0,
        output: model!.cost[0]?.output ?? 0,
        cached: model!.cost[0]?.cache.read ?? 0,
      },
      context: model!.limit.context,
      input: [...model!.capabilities.input],
    }))
  })

  const stateOf = async (sessionID: string) => {
    const known = states.get(sessionID)
    if (known) return known
    const rootOf = async (id: string): Promise<string> => {
      const { parentID } = await ctx.session.get({ sessionID: id })
      return parentID ? rootOf(parentID) : id
    }
    const before = record(() => log.last(sessionID))
    const tokens = before?.steps.flatMap((step) => (step.tokens ? [JSON.parse(step.tokens) as Tokens] : [])) ?? []
    const state: State = {
      root: await rootOf(sessionID).catch(() => sessionID),
      turn: before && {
        ...before.turn,
        ended: before.turn.ended ?? undefined,
        message: before.turn.message ?? undefined,
        judged: before.turn.feedback !== null,
        held: 0,
        output: tokens.reduce((sum, item) => sum + item.output + item.reasoning, 0),
        failing: 0,
        changed: false,
        raised: false,
        lowered: false,
        input: new Set(),
      },
      model: before && candidates.find((candidate) => candidate.id === before.steps.at(-1)?.model),
      due: true,
      first: true,
      asked: false,
      answered: false,
      away: false,
      context: tokens.length ? sizeOf(tokens.at(-1)!) : 0,
    }
    // Two hooks can ask at once; both must get the same state.
    const raced = states.get(sessionID)
    if (raced) return raced
    states.set(sessionID, state)
    return state
  }

  /** The request as a fast model sees it; undefined when it takes too long or fails, and the rules decide alone. */
  async function read(text: string, before: string) {
    const started = Date.now()
    const prompt = [
      READING_PROMPT,
      ...(before ? ["<conversation>", before, "</conversation>"] : []),
      "<request>",
      clip(text, 3000),
      "</request>",
    ].join("\n")
    const model = candidates.find((candidate) => candidate.tier === "fast")!
    const reply = await Promise.race([
      ctx.experimental.generate.text({ prompt, model: { providerID: provider!, id: model.id } }).then(
        (result) => ({ text: result.text, error: undefined }),
        (err: unknown) => ({ text: "", error: err instanceof Error ? err.message.slice(0, 200) : "failed" }),
      ),
      Bun.sleep(READING_MS).then(() => ({ text: "", error: "timeout" })),
    ])
    const score = readingOf(reply.text)
    return { score, ms: Date.now() - started, error: reply.error ?? (score === undefined ? "unreadable" : null) }
  }

  async function begin(sessionID: string, agent: string, state: State) {
    const messages = await ctx.session.context({ sessionID })
    const asked = messages.findLastIndex(
      (message) => message.type === "user" || (message.type === "synthetic" && message.text.trim() !== ""),
    )
    const message = messages[asked]
    const text = message?.type === "user" || message?.type === "synthetic" ? message.text : ""
    const files = message?.type === "user" ? (message.files ?? []) : []
    const input = new Set(
      messages.flatMap((item) =>
        item.type === "user" ? (item.files ?? []).flatMap((file) => kindOf(file.mime) ?? []) : [],
      ),
    )
    const earlier = messages.slice(0, Math.max(0, asked)).flatMap((item) => {
      if (item.type === "user") return [`User: ${clip(item.text, 500)}`]
      if (item.type !== "assistant") return []
      const said = item.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ")
      return said ? [`Assistant: ${clip(said, 500)}`] : []
    })
    const previous = state.turn
    const features = featuresOf(text, files.length)
    const rules = scoreOf(features)
    const hash = Bun.hash(text).toString(36)
    // Compaction takes replies out of the conversation too.
    const undone =
      previous?.message !== undefined &&
      !messages.some((item) => item.id === previous.message) &&
      !messages.some((item) => item.type === "compaction")
    const again = undone && previous.hash === hash
    if (previous && !previous.judged && state.asked)
      record(() =>
        log.setTurn(previous.id, {
          feedback: again ? "regenerated" : undone ? "edited" : "continued",
          feedback_at: Date.now(),
        }),
      )

    // A queued message follows its predecessor without the session going idle in between.
    if (previous && !previous.ended && state.answered) {
      previous.ended = Date.now()
      record(() => log.setTurn(previous.id, { ended: Date.now(), outcome: "succeeded" }))
    }

    const plain = isGreeting(text)
    // These are settled without the fast model, which would only make the user wait.
    const settled = plain || again || agent === "explore"
    const reading = settled ? undefined : await read(text, earlier.slice(-2).join("\n"))
    const chosen: Choice = settled
      ? { tier: "fast", score: rules, propensity: 1, explored: false }
      : choose(rules, reading?.score)
    const decided = ((): { tier: Tier; reason: string } => {
      if (again) return { tier: higher(previous!.tier), reason: "다시 생성을 요청해 한 단계 높였어요" }
      if (plain) return { tier: "fast", reason: "간단한 인사예요" }
      if (agent === "explore") return { tier: "fast", reason: "자료를 찾는 서브에이전트예요" }
      if (features.deep && chosen.tier !== "strong" && !chosen.explored)
        return { tier: atLeast(chosen.tier, "balanced"), reason: "깊이 있는 답을 요청했어요" }
      if (features.followUp && previous && TIERS.indexOf(previous.tier) > TIERS.indexOf(chosen.tier))
        return { tier: previous.tier, reason: "앞선 작업을 이어서 해요" }
      return {
        tier: chosen.tier,
        reason: { fast: "간단한 요청이에요", balanced: "보통 난이도의 요청이에요", strong: "어려운 요청이에요" }[
          chosen.tier
        ],
      }
    })()
    const route = { ...decided, tier: atMost(decided.tier, agent === "explore" ? "balanced" : "strong") }

    // Cheaper is not cheaper when the conversation has to be read again without the cache.
    const current = state.model
    const next = pick(candidates, route.tier, { context: state.context, input, resting: tired() })
    const warm = previous?.ended !== undefined && Date.now() - previous.ended < POLICY.cacheMs
    const work = {
      context: state.context,
      output: previous?.steps ? previous.output / previous.steps : 500,
      steps: Math.max(1, previous?.steps ?? 1),
    }
    if (
      current &&
      next &&
      warm &&
      TIERS.indexOf(next.tier) < TIERS.indexOf(current.tier) &&
      !worthMoving(current.price, next.price, work)
    ) {
      route.tier = current.tier
      route.reason = "대화가 캐시에 있어 쓰던 모델이 더 저렴해요"
    }
    const id = record(() =>
      log.addTurn({
        session_id: sessionID,
        root_id: state.root,
        agent,
        policy: VERSION,
        started: Date.now(),
        features: JSON.stringify({
          ...features,
          input: [...input],
          context: state.context,
          previous: previous?.tier ?? null,
          warm,
          models: candidates.map((candidate) => candidate.id),
        }),
        rules,
        reading: reading?.score ?? null,
        reading_ms: reading?.ms ?? null,
        reading_error: reading?.error ?? null,
        score: chosen.score,
        tier: route.tier,
        // A rule above overrode the draw, so there was no chance in it.
        propensity: route.tier === chosen.tier ? chosen.propensity : 1,
        explored: Number(chosen.explored && route.tier === chosen.tier),
        reason: route.reason,
        request: hash,
      }),
    )
    state.turn = {
      id: id ?? 0,
      started: Date.now(),
      tier: route.tier,
      steps: 0,
      held: 0,
      output: 0,
      toolCalls: 0,
      toolErrors: 0,
      failing: 0,
      changed: false,
      raised: false,
      lowered: false,
      cost: 0,
      hash,
      input,
      judged: false,
    }
    return route.reason
  }

  const tired = () => new Set([...resting].flatMap(([id, until]) => (until > Date.now() ? [id] : [])))

  /** What changes within a request, once each way. */
  function adjust(state: State, turn: Turn) {
    if (!turn.raised && turn.failing >= POLICY.failures && turn.tier !== "strong") {
      Object.assign(turn, { tier: higher(turn.tier), raised: true, failing: 0 })
      return "도구 실패가 이어져 한 단계 높였어요"
    }
    const work = {
      context: state.context,
      output: turn.steps ? turn.output / turn.steps : 500,
      steps: Math.max(POLICY.settle, turn.steps),
    }
    const balanced = candidates.find((candidate) => candidate.tier === "balanced")!
    if (
      !turn.lowered &&
      !turn.raised &&
      turn.tier === "strong" &&
      state.model?.tier === "strong" &&
      turn.held >= POLICY.settle &&
      turn.changed &&
      turn.failing === 0 &&
      worthMoving(state.model.price, balanced.price, work)
    ) {
      Object.assign(turn, { tier: "balanced", lowered: true })
      return "큰 틀이 잡혀 균형 모델이 이어받았어요"
    }
    return undefined
  }

  await ctx.session.hook("prompt", async (event) => {
    ;(await stateOf(event.sessionID)).asked = true
  })
  await ctx.session.hook("experimental.step", async (event) => {
    const state = await stateOf(event.sessionID)
    state.due = true
    state.first = event.first
  })

  await ctx.session.hook("experimental.model.resolve", async (event) => {
    if (!candidates.length) return
    if (event.model.providerID !== provider || event.model.id !== AUTO) {
      if (event.kind !== "primary") return
      const state = await stateOf(event.sessionID)
      state.away = true
      state.model = undefined
      const { turn } = state
      if (!turn || turn.judged) return
      turn.judged = true
      const chosen = event.model.id
      return void record(() => log.setTurn(turn.id, { feedback: `switched:${chosen}`, feedback_at: Date.now() }))
    }
    const use = (model: Candidate) =>
      void (event.model = { ...event.model, id: model.id as typeof event.model.id, variant: undefined })
    const fast = candidates[0]!
    if (event.kind === "title") return use(fast)
    try {
      const state = await stateOf(event.sessionID)
      // Side requests read the same conversation, which the current model has cached.
      if (event.kind !== "primary") return use(state.model ?? fast)
      if (state.away) Object.assign(state, { away: false, due: true })
      const model = state.model
      if (!state.due && model && !tired().has(model.id)) return use(model)
      const isNew = state.due && (!state.turn || (state.asked && (state.first || state.answered)))
      const begun = isNew ? await begin(event.sessionID, event.agent, state) : undefined
      if (isNew) state.asked = false
      state.answered = false
      const turn = state.turn!
      const changed = isNew ? undefined : adjust(state, turn)
      const next = pick(candidates, turn.tier, { context: state.context, input: turn.input, resting: tired() }) ?? fast
      const stood =
        next.tier !== turn.tier && model?.id !== next.id ? "고른 모델을 지금 쓸 수 없어 대신해요" : undefined
      const reason = stood ?? changed ?? begun ?? "같은 모델로 이어서 해요"
      if (model?.id !== next.id) turn.held = 0
      state.model = next
      const row: StepRow = { model: next.id, tier: next.tier, reason }
      // Asked again for the same step: the first model failed.
      const open = state.due ? undefined : state.step
      if (open) record(() => log.setStep(open.id, row))
      else {
        turn.steps++
        const id = record(() =>
          log.addStep({
            ...row,
            turn_id: turn.id,
            session_id: event.sessionID,
            root_id: state.root,
            number: turn.steps,
            context: state.context,
            started: Date.now(),
          }),
        )
        state.step = { id: id ?? 0, toolCalls: 0, toolErrors: 0 }
      }
      state.due = false
      use(next)
    } catch (err) {
      warn("routing")(err)
      use(fast)
    }
  })

  // A model that is overloaded or gone rests, and the retry goes to the nearest one that works.
  await ctx.session.hook("retry", (event) => {
    const state = states.get(event.sessionID)
    if (!state?.model || state.model.id !== event.model.id || !event.decision.retry) return
    resting.set(event.model.id, Date.now() + POLICY.restMs)
  })

  await ctx.tool.hook("execute.after", (event) => {
    const state = states.get(event.sessionID)
    if (!state?.turn || !state.step) return
    const failed = event.status !== "completed"
    state.turn.toolCalls++
    state.step.toolCalls++
    state.turn.failing = failed ? state.turn.failing + 1 : 0
    if (failed) {
      state.turn.toolErrors++
      state.step.toolErrors++
    }
    if (!failed && CHANGES.test(event.tool)) state.turn.changed = true
    const { id, toolCalls, toolErrors } = state.step
    record(() => log.setStep(id, { tool_calls: toolCalls, tool_errors: toolErrors }))
  })

  const watch = async () => {
    for await (const event of ctx.event.subscribe({
      types: [
        "session.step.started",
        "session.step.first-token",
        "session.step.ended",
        "session.step.failed",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.deleted",
      ],
    })) {
      // Other folders' sessions belong to their own copy of this plugin.
      const state = states.get(event.data.sessionID)
      if (state) record(() => follow(event, state))
    }
  }
  function follow(event: { type: string; created: number; data: { sessionID: string } }, state: State) {
    const { turn, step } = state
    const data = event.data as Record<string, unknown> & { sessionID: string }
    if (event.type === "session.deleted") return void states.delete(data.sessionID)
    if (!turn || state.away) return
    if (event.type.startsWith("session.execution.")) {
      turn.ended = Date.now()
      return log.setTurn(turn.id, {
        ended: event.created,
        outcome: event.type.slice("session.execution.".length),
        ...totals(turn),
      })
    }
    if (!step) return
    if (event.type === "session.step.started") {
      turn.message ??= String(data.assistantMessageID)
      return log.setStep(step.id, { message_id: String(data.assistantMessageID), started: event.created })
    }
    if (event.type === "session.step.first-token") return log.setStep(step.id, { first_token: event.created })
    const tokens = data.tokens as Tokens | undefined
    if (tokens) {
      state.context = sizeOf(tokens)
      turn.output += tokens.output + tokens.reasoning
    }
    turn.held++
    state.answered = event.type === "session.step.ended" && data.finish !== "tool-calls"
    turn.cost += Number(data.cost ?? 0)
    log.setStep(step.id, {
      ended: event.created,
      finish: typeof data.finish === "string" ? data.finish : null,
      error: data.error ? String(Object(data.error).type) : null,
      cost: Number(data.cost ?? 0),
      tokens: tokens ? JSON.stringify(tokens) : null,
    })
    log.setTurn(turn.id, totals(turn))
  }
  void watch().catch(warn("events"))
}

const totals = (turn: Turn) => ({
  steps: turn.steps,
  tool_calls: turn.toolCalls,
  tool_errors: turn.toolErrors,
  cost: turn.cost,
})

type Tokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
/** What the conversation holds after a step. */
const sizeOf = (tokens: Tokens) => tokens.input + tokens.cache.read + tokens.cache.write + tokens.output

const clip = (text: string, size: number) =>
  text.length <= size ? text : `${text.slice(0, size * 0.7)} … ${text.slice(-size * 0.3)}`

function kindOf(mime: string) {
  if (mime === "application/pdf") return "pdf"
  return ["image", "audio", "video"].find((kind) => mime.startsWith(`${kind}/`))
}
