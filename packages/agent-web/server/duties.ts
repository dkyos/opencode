/**
 * Agents with a duty (담당): they have a goal instead of steps, and find their work themselves.
 *
 * A shift starts by the schedule, by hand or when the user answers. The agent looks at the state of things and plans up to
 * three tasks; code then runs them one after the other as runs of flows.ts: work that only reads, a check by another
 * session, and the user's approval before anything is written. While tasks get done it plans again, a few rounds at most.
 * What waits for the user does not hold up the rest.
 *
 * A shift begins with what the user said since the last one, in answers, corrections and refusals: the agent picks what holds
 * from then on (lessons). It sees only the user's words for that, and a lesson gives it no rights.
 *
 *   GET    /agent-api/duties                   agents, the runs that wait for the user, today's cost
 *   POST   /agent-api/duties                   an agent                  PATCH, DELETE /agent-api/duties/:id
 *   POST   /agent-api/duties/:id/start | stop
 *   POST   /agent-api/duties/:id/lesson        { id, text }: corrects what it learned, or removes it with an empty text
 *   POST   /agent-api/duties/:id/tell          { text, task? }: a request, or the answer to the question of a task
 *
 * Results are approved, sent back or refused at /agent-api/flows/runs/:id. The plan is only data: it is read with limits,
 * and cannot give a task more rights than a flow has.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Refused, respond } from "./answers"
import { learnPrompt, MAX_LOOKS, MAX_NEW, MAX_TASKS, planPrompt, workPrompt } from "./duty-prompts"
import { type createFlows, PLAN, type Run, type Step } from "./flows"
import { DAY, lastDue, nextDue, parseSchedule, type Schedule, type Wakes } from "./schedule"
import { replace } from "./suggestions"

export const DUTIES = "/agent-api/duties"
const MAX_DUTIES = 10
const MAX_QUESTIONS = 2
const MAX_ROUNDS = 3
const KEEP_TASKS = 60
const MAX_NOTES = 4000
/** What an agent learned goes with each of its requests. */
const MAX_LESSONS = 20
const MAX_FEEDBACK = 30

export type TaskState = "todo" | "working" | "review" | "question" | "done" | "failed" | "dropped"
export type Task = {
  id: string
  title: string
  why: string
  /** What the user needs to know to answer a question, and answers to pick from. */
  detail?: string
  options?: string[]
  /** What to do, and what a good result is. Empty for a question. */
  work: string
  check: string
  /** What to write where once the user approved the result. */
  write: string
  state: TaskState
  result: string
  note?: string
  run?: string
  session?: string
  created: number
  ended?: number
  /** How many of the user's remarks on the run were passed on to be learned from. */
  heard?: number
}
type Content = { name: string; goal: string; guide: string; schedule: Schedule | null; limit: number }
export type Duty = Content & {
  id: string
  created: number
  /** Schedules count from here. */
  since: number
  /** The agent's own notes for its next shifts. */
  notes: string
  /** What the user said since the last plan. */
  inbox: string[]
  /** The same and more, until the agent thought about what to learn from it. */
  feedback?: Feedback[]
  lessons?: Lesson[]
  tasks: Task[]
  shift?: { started: number; rounds: number; planned: number; plan?: string; heard: number; learn?: { run: string; heard: number }; learned?: boolean }
  last?: { at: number; report: string; note?: string }
}
/** What the user said to the agent, and about what. */
export type Feedback = { said: string; about: string }
export type Lesson = { id: string; text: string; /** The user's words it comes from. */ said: string; at: number }
export type Duties = {
  duties: (Duty & { spent: number })[]
  waiting: Pick<Run, "id" | "duty" | "name" | "session" | "output" | "steps" | "step">[]
  /** How many results wait for the user, those of flows included. */
  waits: number
  spent: number
  limit: number
  wakes: Wakes
}

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "")

function parseDuty(input: unknown, most: number): Content {
  const body = Object(input) as Record<string, unknown>
  const name = clip(body.name, 61)
  if (!name || name.length > 60) throw new Refused("이름은 60자까지 쓸 수 있어요.")
  const goal = clip(body.goal, 2001)
  if (!goal || goal.length > 2000) throw new Refused("목표를 2,000자 안으로 적어 주세요.")
  const guide = clip(body.guide, 4001)
  if (guide.length > 4000) throw new Refused("지킬 것은 4,000자까지 쓸 수 있어요.")
  const limit = Number(body.limit)
  if (!(limit >= 0.1 && limit <= most)) throw new Refused(`하루 비용은 $0.1에서 $${most} 사이로 정해 주세요.`)
  return { name, goal, guide, schedule: parseSchedule(body.schedule), limit }
}

/** Reads the plan out of the agent's answer. */
export function parsePlan(answer: string) {
  const plan = Object(JSON.parse(/\{.*\}/s.exec(answer)?.[0] ?? "null")) as Record<string, unknown>
  if (!Array.isArray(plan.tasks)) throw new Error("no tasks")
  const tasks = plan.tasks.slice(0, MAX_TASKS).flatMap((item) => {
    const task = Object(item) as Record<string, unknown>
    const [title, work] = [clip(task.title, 100), clip(task.work, 4000)]
    return title && work ? [{ title, work, why: clip(task.why, 300), check: clip(task.check, 1000), write: clip(task.write, 1000) }] : []
  })
  const questions = (Array.isArray(plan.questions) ? plan.questions : []).slice(0, MAX_QUESTIONS).map((item) => {
    const question = Object(item) as Record<string, unknown>
    const options = (Array.isArray(question.options) ? question.options : []).map((option) => clip(option, 60)).filter(Boolean)
    return { title: clip(typeof item === "string" ? item : question.title, 300), detail: clip(question.detail, 600), options: options.slice(0, 4) }
  })
  const drop = Array.isArray(plan.drop) ? plan.drop.map(String) : []
  return { tasks, questions: questions.filter((question) => question.title), drop, report: clip(plan.report, 1500), notes: clip(plan.notes, MAX_NOTES) }
}

/** Reads what the agent learned. Each lesson must name the words of the user it is from, which are kept with it. */
export function parseLessons(answer: string, feedback: Feedback[]) {
  const body = Object(JSON.parse(/\{.*\}/s.exec(answer)?.[0] ?? "")) as Record<string, unknown>
  return (Array.isArray(body.lessons) ? body.lessons : [])
    .flatMap((item) => {
      const lesson = Object(item) as Record<string, unknown>
      const said = feedback[Number(lesson.from) - 1]?.said
      const text = clip(lesson.text, 200)
      return text && said ? [{ text, said: said.slice(0, 300), replaces: clip(lesson.replaces, 20) }] : []
    })
    .slice(0, MAX_NEW)
}

const stepsOf = (duty: Duty, task: Task): Step[] => [
  { type: "agent", text: workPrompt(duty, task) },
  ...(task.check ? [{ type: "check" as const, text: task.check }] : []),
  ...(task.write ? [{ type: "approve" as const, text: "" }, { type: "write" as const, text: task.write }] : []),
]

export function createDuties(options: {
  data: string
  flows: ReturnType<typeof createFlows>
  notify?: (message: { session?: string; body: string }) => Promise<unknown>
}) {
  const { flows } = options
  const file = join(options.data, "agent-duties.json")
  mkdirSync(options.data, { recursive: true })
  const state: { duties: Duty[] } = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { duties: Duty[] }) : { duties: [] }
  let working = false

  function save() {
    for (const duty of state.duties) {
      const over = duty.tasks.filter((task) => task.ended)
      const drop = new Set(over.slice(0, Math.max(0, over.length - KEEP_TASKS)))
      if (drop.size) duty.tasks = duty.tasks.filter((task) => !drop.has(task))
    }
    replace(file, JSON.stringify(state, null, 1))
  }

  const close = (task: Task, result: "done" | "failed" | "dropped", note?: string) =>
    Object.assign(task, { state: result, ended: Date.now(), ...(note ? { note } : {}) })

  function hear(duty: Duty, said: string, about: string) {
    duty.feedback ??= []
    if (duty.feedback.length < MAX_FEEDBACK) duty.feedback.push({ said, about })
  }

  function learn(duty: Duty, answer: string, feedback: Feedback[]) {
    const lessons = (duty.lessons ??= [])
    for (const { text, said, replaces } of parseLessons(answer, feedback)) {
      const known = lessons.find((item) => item.id === replaces)
      if (known) Object.assign(known, { text, said, at: Date.now() })
      else if (lessons.length < MAX_LESSONS && !lessons.some((item) => item.text === text)) lessons.push({ id: randomBytes(4).toString("hex"), text, said, at: Date.now() })
    }
  }

  /** Takes over what became of the runs. */
  function settle(duty: Duty) {
    for (const task of duty.tasks) {
      if (task.ended || !task.run) continue
      const run = flows.run(task.run)
      if (!run) {
        close(task, "failed", "실행 기록을 찾지 못했어요.")
        continue
      }
      task.result = run.output
      for (const said of run.said?.slice(task.heard ?? 0) ?? []) hear(duty, said, `"${task.title}"의 결과를 고치거나 거절하며 한 말`)
      task.heard = run.said?.length ?? 0
      if (run.state === "waiting") task.state = "review"
      if (run.state === "running") task.state = "working"
      if (run.state === "done") close(task, "done")
      if (run.state === "failed") close(task, "failed", run.note)
      if (run.state === "stopped") close(task, "dropped", run.note)
    }
  }

  /** Whether work got done since; an answered question is none. */
  const finished = (duty: Duty, since: number) => duty.tasks.some((task) => task.work && task.state === "done" && (task.ended ?? 0) > since)

  function finish(duty: Duty, note?: string) {
    const started = duty.shift?.started ?? 0
    duty.shift = undefined
    duty.last = { report: duty.last?.report ?? "", at: Date.now(), ...(note ? { note } : {}) }
    const waits = duty.tasks.filter((task) => task.state === "review" || task.state === "question").length
    const did = finished(duty, started)
    if (!waits && !did && !note) return
    const body = waits ? `업무 에이전트가 확인을 기다려요 (${waits}개)` : note ? "업무 에이전트가 일을 멈췄어요" : "업무 에이전트가 일을 마쳤어요"
    void options.notify?.({ body }).catch(() => {})
  }

  function adopt(duty: Duty, answer: string) {
    const plan = parsePlan(answer)
    const now = Date.now()
    const blank = { why: "", work: "", check: "", write: "", result: "", created: now }
    const id = () => randomBytes(4).toString("hex")
    for (const task of duty.tasks) if (plan.drop.includes(task.id) && (task.state === "todo" || task.state === "question")) close(task, "dropped", "더 필요하지 않아요.")
    duty.tasks.push(
      ...plan.tasks.map((task): Task => ({ ...blank, ...task, id: id(), state: "todo" })),
      ...plan.questions.map((question): Task => ({ ...blank, ...question, id: id(), state: "question" })),
    )
    duty.inbox = duty.inbox.slice(duty.shift?.heard ?? 0)
    if (plan.notes) duty.notes = plan.notes
    duty.last = { at: now, report: plan.report }
  }

  const launch = (duty: Duty, name: string, steps: Step[], rest: { calls?: number; bare?: boolean } = {}) =>
    flows.launch({ ...rest, flow: duty.id, duty: duty.id, name, steps, version: 1, quiet: false, scheduled: false })

  /** Moves a shift on as far as it goes without waiting. */
  function proceed(duty: Duty) {
    settle(duty)
    const shift = duty.shift
    if (!shift) return
    if (shift.learn) {
      const run = flows.run(shift.learn.run)
      if (run && !run.ended) return
      const heard = duty.feedback?.slice(0, shift.learn.heard) ?? []
      // What it could not think about now is there for the next shift.
      if (run?.state === "done") {
        duty.feedback = duty.feedback?.slice(heard.length)
        try {
          learn(duty, run.output, heard)
        } catch (err) {
          console.error(`duty ${duty.id}: lessons: ${err instanceof Error ? err.message : err}`)
        }
      }
      Object.assign(shift, { learn: undefined, learned: true })
    }
    if (shift.plan) {
      const run = flows.run(shift.plan)
      if (run && !run.ended) return
      shift.plan = undefined
      if (run?.state !== "done") return finish(duty, run?.note ?? "계획을 끝내지 못했어요.")
      try {
        adopt(duty, run.output)
      } catch (err) {
        console.error(`duty ${duty.id}: ${err instanceof Error ? err.message : err}`)
        return finish(duty, "계획을 읽지 못했어요. 다시 시작해 주세요.")
      }
    }
    if (duty.tasks.some((task) => task.state === "working")) return
    const task = duty.tasks.find((item) => item.state === "todo")
    const more = shift.rounds < MAX_ROUNDS && (duty.inbox.length > 0 || finished(duty, shift.planned))
    if (!task && shift.rounds > 0 && !more) return finish(duty)
    if (flows.spent(duty.id) >= duty.limit) return finish(duty, `오늘 쓸 비용($${duty.limit})을 다 썼어요. 남은 일은 다음 근무 때 이어서 해요.`)
    try {
      // Before any work, so that it already counts for this shift.
      if (duty.feedback?.length && !shift.learned) {
        const heard = [...duty.feedback]
        const steps: Step[] = [{ type: "agent", text: learnPrompt(duty, heard) }]
        shift.learn = { heard: heard.length, run: launch(duty, `돌아보기: ${duty.name}`, steps, { bare: true }).id }
        return
      }
      if (task) {
        const run = launch(duty, task.title, stepsOf(duty, task))
        return void Object.assign(task, { state: "working", run: run.id, session: run.session })
      }
      Object.assign(shift, { rounds: shift.rounds + 1, planned: Date.now(), heard: duty.inbox.length })
      shift.plan = launch(duty, `${PLAN}${duty.name}`, [{ type: "agent", text: planPrompt(duty, flows.zone) }], { calls: MAX_LOOKS }).id
    } catch (err) {
      finish(duty, err instanceof Error ? err.message : String(err))
    }
  }

  function sync(now = Date.now()) {
    // Starting or stopping a run calls back in here.
    if (working) return
    working = true
    try {
      for (const duty of state.duties) {
        const due = duty.schedule ? lastDue(duty.schedule, flows.zone, now) : undefined
        if (due !== undefined && due > duty.since) {
          duty.since = now
          if (now - due <= DAY) start(duty)
        }
        proceed(duty)
      }
      save()
    } finally {
      working = false
    }
  }
  flows.listen(sync)

  const start = (duty: Duty) => void (duty.shift ??= { started: Date.now(), rounds: 0, planned: 0, heard: 0 })

  /** Ends the shift and what is being worked on; `all` ends what waits for the user as well. */
  function stop(duty: Duty, all = false) {
    const shift = duty.shift
    duty.shift = undefined
    const runs = duty.tasks.filter((task) => task.state === "working" || (all && task.state === "review")).map((task) => task.run)
    for (const id of [shift?.plan, shift?.learn?.run, ...runs]) if (id) flows.stop(id)
  }

  function tell(duty: Duty, input: unknown) {
    const body = Object(input) as Record<string, unknown>
    const text = clip(body.text, 2000)
    if (!text) throw new Refused("내용을 적어 주세요.")
    if (duty.inbox.length >= 20) throw new Refused("아직 읽지 않은 말이 많아요. 에이전트가 읽은 뒤에 적어 주세요.")
    const task = body.task === undefined ? undefined : duty.tasks.find((item) => item.id === body.task && item.state === "question")
    if (body.task !== undefined && !task) throw new Refused("이미 끝난 질문이에요.")
    if (task) {
      task.result = text
      close(task, "done")
    }
    duty.inbox.push(task ? `질문 "${task.title}"에 대한 답: ${text}` : text)
    hear(duty, text, task ? `질문 "${task.title}"에 대한 답` : "사용자가 먼저 한 말")
    start(duty)
  }

  /** The user has the last word on what was learned: an empty text takes it away. */
  function correct(duty: Duty, input: unknown) {
    const { id, text } = Object(input) as Record<string, unknown>
    const lesson = duty.lessons?.find((item) => item.id === id)
    if (!lesson || typeof text !== "string") throw new Refused("없는 내용이에요.")
    if (text.trim()) return void (lesson.text = clip(text, 200))
    duty.lessons = duty.lessons?.filter((item) => item !== lesson)
  }

  async function route(req: Request, url: URL) {
    const [id = "", action] = url.pathname.slice(DUTIES.length + 1).split("/")
    if (req.method === "GET" && !id) return
    const body = req.method === "DELETE" ? undefined : await req.json().catch(() => undefined)
    if (req.method === "POST" && !id) {
      if (state.duties.length >= MAX_DUTIES) throw new Refused(`업무 에이전트는 ${MAX_DUTIES}개까지 만들 수 있어요.`)
      const now = Date.now()
      state.duties.push({ ...parseDuty(body, flows.limit), id: `duty_${randomBytes(6).toString("hex")}`, created: now, since: now, notes: "", inbox: [], tasks: [] })
      return sync()
    }
    const duty = state.duties.find((item) => item.id === id)
    if (!duty) throw new Refused("없는 에이전트예요.")
    if (req.method === "PATCH") {
      Object.assign(duty, parseDuty(body, flows.limit), { since: Date.now() })
      // The notes are the user's to correct.
      const { notes } = Object(body) as Record<string, unknown>
      if (typeof notes === "string") duty.notes = clip(notes, MAX_NOTES)
      return sync()
    }
    if (req.method === "DELETE") {
      stop(duty, true)
      state.duties = state.duties.filter((item) => item !== duty)
      return sync()
    }
    if (req.method !== "POST") throw new Refused("지원하지 않는 요청이에요.")
    const act = { start: () => start(duty), stop: () => stop(duty), tell: () => tell(duty, body), lesson: () => correct(duty, body) }[action ?? ""]
    if (!act) throw new Refused("지원하지 않는 요청이에요.")
    act()
    sync()
  }

  const list = (): Duties => ({
    duties: state.duties.map((duty) => ({ ...duty, spent: flows.spent(duty.id) })),
    waiting: state.duties.flatMap((duty) =>
      duty.tasks.flatMap((task) => {
        const run = task.state === "review" && task.run ? flows.run(task.run) : undefined
        if (run?.state !== "waiting") return []
        return [{ id: run.id, duty: duty.id, name: run.name, session: run.session, output: run.output, steps: run.steps, step: run.step }]
      }),
    ),
    waits: flows.waits(),
    spent: flows.spent(),
    limit: flows.limit,
    wakes: flows.wakes,
  })

  return {
    /** When a schedule comes up next. */
    next: (now = Date.now()) =>
      Math.min(...state.duties.flatMap((duty) => (duty.schedule ? [nextDue(duty.schedule, flows.zone, now) ?? Infinity] : []))),
    handle: (req: Request, url: URL) => respond("duties", "에이전트를 읽거나 저장하지 못했어요.", route(req, url), list),
  }
}
