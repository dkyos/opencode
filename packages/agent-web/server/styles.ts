/**
 * Reply styles: prompts that say how the agent writes its answers. One is in use, in every chat.
 *
 *   GET    /agent-api/styles          the styles, the one in use, and what every reply is told besides
 *   POST   /agent-api/styles          { name, prompt, use? }
 *   POST   /agent-api/styles/active   { id }
 *   PATCH  /agent-api/styles/:id      { name?, prompt?, use? }
 *   DELETE /agent-api/styles/:id
 *
 * The user's styles are in one file in opencode's data directory, which server/state.ts carries across Cloud Run
 * instances. What the model reads is written next to it: opencode's config names that file under `instructions`, and
 * opencode watches it, so a change counts from the next model step on, in running chats too.
 *
 * The Vite dev server serves the same API.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const STYLES = "/agent-api/styles"
const FILE = "agent-styles.json"
const MAX_NAME = 40
const MAX_PROMPT = 8000
const MAX_STYLES = 50

type Saved = { id: string; name: string; prompt: string }
type State = { active: string; styles: Saved[] }
export type Style = Saved & { builtin: boolean }
export type Styles = { active: string; styles: Style[]; fixed: string }

const BUILTIN: Saved[] = [
  {
    id: "default",
    name: "기본",
    prompt: [
      "Write chat replies the way a good messenger assistant does:",
      "- Start with the answer in one or two sentences. No preamble, and do not restate the question or repeat yourself.",
      '- Keep it short: a simple question gets a few sentences, others at most about five short bullets (Markdown "- " lists). Go longer only when the user asks for detail or the task needs it, and offer more in one closing line when there is more worth knowing.',
      "- Sound warm and natural. In Korean use the polite 해요 style.",
      "- Use a few fitting emoji, at the start of the answer or of a bullet: usually one to four per reply. None in code, files, commits or documents you write.",
      "- Bold only the key words. Use headings only in long replies, and no horizontal rules.",
      "- Do not narrate the tools you use.",
    ].join("\n"),
  },
  {
    id: "concise",
    name: "간결하게",
    prompt: [
      "- 결론만 한두 문장으로 답해요. 꼭 필요할 때만 짧은 목록을 최대 3개까지 덧붙여요.",
      "- 인사, 서론, 마무리 말, 이모지는 쓰지 않아요.",
      "- 배경 설명은 물어볼 때만 해요.",
    ].join("\n"),
  },
  {
    id: "detailed",
    name: "자세히 설명",
    prompt: [
      "- 결론을 먼저 말하고, 이유와 배경을 차근차근 설명해요.",
      "- 어려운 용어는 처음 나올 때 쉬운 말로 풀어 주고, 구체적인 예를 하나 이상 들어요.",
      "- 내용이 길면 소제목으로 나누고, 비교할 것은 표로 정리해요.",
      "- 주의할 점이나 예외가 있으면 끝에 알려 줘요.",
      "- 해요체로 친절하게 쓰고, 이모지는 쓰지 않아요.",
    ].join("\n"),
  },
  {
    id: "formal",
    name: "업무 보고",
    prompt: [
      "- 격식 있는 합니다체로 씁니다. 이모지와 감탄사는 쓰지 않습니다.",
      "- 요약, 근거, 다음 할 일의 순서로 정리합니다. 짧은 답이면 요약만 씁니다.",
      "- 수치에는 단위와 기준 시점을 함께 적고, 사실과 추정을 구분합니다.",
      "- 여러 항목을 비교할 때는 표를 씁니다.",
    ].join("\n"),
  },
]

/** What the chat needs whatever the style: the language, and what it can draw. */
const fixedPart = (language: string) =>
  [
    ...(language
      ? [
          `Reply to the user in ${language}, whatever language the files, tools or web pages you read are in, unless the user asks for another language.`,
        ]
      : []),
    "Keep code, identifiers, commands and file paths as they are.",
    "",
    "The chat can draw these; use them only when they explain better than words:",
    "- LaTeX math ($...$ inline, $$...$$ on its own line) and ```mermaid code blocks.",
    "- Charts, from a ```chart code block holding one JSON object. Use one when three or more numbers are compared or change over time, and say in a sentence what it shows instead of listing the same numbers again. Only real numbers: never invent data for a chart. Put the block at the top level, not inside a list.",
    '  {"type":"bar","title":"월별 매출","unit":"만원","labels":["1월","2월","3월"],"series":[{"name":"2025","data":[120,135,150]},{"name":"2026","data":[140,null,171]}]}',
    '  type: "line" or "area" over time, "bar" to compare ("stacked":true for parts, "horizontal":true for rankings), "pie" for shares of one whole (at most 6), "scatter" with "xLabel", "yLabel" and points as [x,y] in "data". One unit per chart, at most 8 series.',
  ].join("\n")

/** The file opencode reads, for `instructions` in its config. */
export const styleFile = (data: string) => join(data, "agent-style.md")

export function createStyles(data: string, language = process.env.AGENT_LANGUAGE ?? "Korean") {
  const file = join(data, FILE)
  const fixed = fixedPart(language)

  const read = (): State => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as State) : { active: "default", styles: [] })
  const replace = (path: string, text: string) => {
    mkdirSync(data, { recursive: true })
    writeFileSync(`${path}.new`, text)
    renameSync(`${path}.new`, path)
  }
  const activeOf = (state: State) => [...BUILTIN, ...state.styles].find((style) => style.id === state.active) ?? BUILTIN[0]!
  const apply = (state: State) =>
    replace(
      styleFile(data),
      [
        fixed,
        "",
        "# Reply style",
        "",
        "How the user wants chat replies written. It does not apply to code, files or commits. A project's own instructions and what the user asks for in the chat come first.",
        "",
        activeOf(state).prompt,
        "",
      ].join("\n"),
    )
  const show = (state: State) =>
    Response.json(
      {
        active: activeOf(state).id,
        styles: [...BUILTIN.map((style) => ({ ...style, builtin: true })), ...state.styles.map((style) => ({ ...style, builtin: false }))],
        fixed,
      } satisfies Styles,
      { headers: { "cache-control": "no-store" } },
    )
  const save = (state: State) => {
    replace(file, JSON.stringify(state, null, 2))
    apply(state)
    return show(state)
  }

  // opencode watches only what is there when it starts. An unreadable list must not keep the app from starting.
  try {
    apply(read())
  } catch (err) {
    console.error(`styles: ${err instanceof Error ? err.message : err}`)
    apply({ active: "default", styles: [] })
  }

  async function route(req: Request, url: URL) {
    const id = decodeURIComponent(url.pathname.slice(STYLES.length + 1))
    if (req.method === "GET" && !id) return show(read())
    const body = Object(await req.json().catch(() => undefined)) as Record<string, unknown>
    // Read after the body arrived, so that nothing saved meanwhile is lost.
    const state = read()

    if (req.method === "POST" && id === "active") {
      const wanted = [...BUILTIN, ...state.styles].find((style) => style.id === body.id)
      return wanted ? save({ ...state, active: wanted.id }) : fail(404, "없는 스타일이에요.")
    }
    const known = state.styles.find((style) => style.id === id)
    if (id && !known) return BUILTIN.some((style) => style.id === id) ? fail(403, "기본 제공 스타일은 바꿀 수 없어요. 복제해서 고쳐 주세요.") : fail(404, "없는 스타일이에요.")
    if (req.method === "DELETE" && known)
      return save({ active: state.active === id ? "default" : state.active, styles: state.styles.filter((style) => style !== known) })
    if (!(req.method === "POST" && !id) && !(req.method === "PATCH" && known)) return fail(405, "지원하지 않는 요청이에요.")

    const name = typeof body.name === "string" ? body.name.trim() : (known?.name ?? "")
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : (known?.prompt ?? "")
    if (!name || name.length > MAX_NAME) return fail(400, `이름은 ${MAX_NAME}자까지 쓸 수 있어요.`)
    if (!prompt || prompt.length > MAX_PROMPT) return fail(400, `프롬프트는 ${MAX_PROMPT.toLocaleString("ko-KR")}자까지 쓸 수 있어요.`)
    if (!known && state.styles.length >= MAX_STYLES) return fail(400, `스타일은 ${MAX_STYLES}개까지 만들 수 있어요.`)
    const next = { id: known?.id ?? `style-${randomBytes(4).toString("hex")}`, name, prompt }
    return save({
      active: body.use === true ? next.id : state.active,
      styles: known ? state.styles.map((style) => (style === known ? next : style)) : [...state.styles, next],
    })
  }

  return (req: Request, url: URL) =>
    route(req, url).catch((err) => {
      console.error(`styles: ${err instanceof Error ? err.message : err}`)
      return fail(500, "스타일을 읽거나 저장하지 못했어요.")
    })
}

const fail = (status: number, error: string) => Response.json({ error }, { status })
