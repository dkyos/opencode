/**
 * The only way of the cells to the models. It has the credentials, counts what each person's calls cost and stops them at
 * their limits:
 *
 *   POST /models/<provider>/models/<model>:streamGenerateContent   Gemini on Vertex AI
 *   POST /models/<provider>/chat/completions                       whatever talks like OpenAI
 *
 * Only what is known to be priced goes through: no other addresses, no tools the provider runs and bills by itself, no
 * faster and dearer tier, and no files by address, which the provider would fetch with the hub's rights.
 *
 * An answer cannot get longer than what is held for it: its limit is lowered when little is left of the person's.
 */
import type { Audit } from "./audit"
import type { Member } from "./members"
import { costOf, type Prices, type Tokens } from "./prices"
import { today, type Usage } from "./usage"

export type Provider =
  | { kind: "vertex"; project: string; location: string; /** For tests. */ url?: string; token(): Promise<string> }
  | { kind: "openai"; url: string; token(): Promise<string> }

const MOST = 50 * 1024 ** 2
/** Bodies in memory at once, of all together. One person's may fill `MOST` of it. */
const ROOM = 3 * MOST
/** The limit of an answer whose length nobody named. */
const ANSWER = 32_768
/** An answer is not cut shorter than this to fit in what is left; the call is refused instead. */
const SHORT = 8_192
/** Tokens a second a model writes at most, to guess what one cost that was given up before it said anything. */
const SPEED = 200

const refuse = (status: number, message: string) =>
  Response.json({ error: { code: status, message, status: "REFUSED" } }, { status })
const LIMITS = {
  day: "오늘 쓸 수 있는 한도를 다 썼어요. 내일 0시부터 다시 쓸 수 있어요. 급하면 관리자에게 한도를 올려 달라고 해 주세요.",
  month: "이번 달에 쓸 수 있는 한도를 다 썼어요. 관리자에게 한도를 올려 달라고 해 주세요.",
  company: "회사 전체의 이번 달 한도를 다 썼어요. 관리자에게 알려 주세요.",
}

export type Relay = (req: Request, path: string, member: Member) => Promise<Response>

export function createRelay(options: {
  providers: Record<string, Provider>
  /** "provider/model"; empty for every model with a price. */
  models: string[]
  prices: Prices
  usage: Usage
  audit: Audit
}): Relay {
  const open = new Map<string, number>()

  return async (req, path, member) => {
    const length = Number(req.headers.get("content-length") ?? NaN)
    if (!(length <= MOST)) return refuse(413, "한 번에 보내는 내용이 너무 커요.")
    const mine = open.get(member.cell) ?? 0
    const all = [...open.values()].reduce((a, b) => a + b, 0)
    if (mine + length > MOST || all + length > ROOM) {
      const res = refuse(429, "한꺼번에 보내는 내용이 너무 많아요. 잠시 뒤 다시 시도해 주세요.")
      res.headers.set("retry-after", "2")
      return res
    }
    open.set(member.cell, mine + length)
    // Until the answer begins; by then the body is sent.
    return forward(req, path, member).finally(() => {
      const left = (open.get(member.cell) ?? 0) - length
      if (left > 0) open.set(member.cell, left)
      else open.delete(member.cell)
    })
  }

  async function forward(req: Request, path: string, member: Member): Promise<Response> {
    const [, id = "", rest = ""] = /^\/models\/([\w.-]+)\/(.+)$/.exec(path) ?? []
    const provider = Object.hasOwn(options.providers, id) ? options.providers[id] : undefined
    if (!provider || req.method !== "POST") return refuse(404, "이 모델 서비스는 쓸 수 없어요.")
    const body = (await req.json().catch(() => undefined)) as Record<string, any> | undefined
    if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "the body is not JSON")

    const gemini = /^models\/([\w.-]+):(streamGenerateContent|generateContent)$/.exec(rest)
    const model =
      provider.kind === "vertex" ? gemini?.[1] : rest === "chat/completions" ? String(body.model) : undefined
    if (!model) return refuse(404, "이 모델 기능은 쓸 수 없어요.")
    const name = `${id}/${model}`
    const price =
      options.models.length && !options.models.includes(name) ? undefined : await options.prices.of(id, model)
    if (!price) return refuse(403, `${model} 모델은 이 회사에서 쓸 수 없어요. 다른 모델을 골라 주세요.`)
    // Vertex takes every name in snake_case as well, which would get past what is looked at here.
    if (provider.kind === "vertex" && [body, body.generationConfig, ...partsOf(body)].some(snake))
      return refuse(400, "names in snake_case are not accepted")
    const tools: unknown[] = Array.isArray(body.tools) ? body.tools : body.tools ? [body.tools] : []
    const foreign = tools.some((tool) =>
      provider.kind === "vertex"
        ? Object.keys(Object(tool)).some((key) => key !== "functionDeclarations")
        : Object(tool).type !== "function",
    )
    if (foreign) return refuse(400, "모델 서비스가 직접 실행하는 도구는 쓸 수 없어요.")
    if (partsOf(body).some(remote)) return refuse(400, "파일은 주소 말고 내용으로 보내 주세요.")
    // Each answer beside the first is paid for, too.
    if (provider.kind === "openai") {
      delete body.service_tier
      delete body.web_search_options
      delete body.n
      if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true }
    } else {
      delete body.serviceTier
      delete body.generationConfig?.candidateCount
    }

    const guess = { input: guessTokens(body), cached: 0, output: 0 }
    const asked = Number(
      provider.kind === "vertex"
        ? body.generationConfig?.maxOutputTokens
        : (body.max_completion_tokens ?? body.max_tokens),
    )
    const wanted = asked >= 1 ? Math.floor(asked) : ANSWER
    const costs = (output: number) => costOf(price, { ...guess, output })
    const hold = await options.usage.hold(member, costs(Math.min(SHORT, wanted)), costs(wanted))
    if (typeof hold === "string") {
      await options.usage.add(member, { refused: 1 })
      await options.audit.once(
        `${member.cell} ${hold} ${today()}`,
        "limit.hit",
        member.email,
        undefined,
        { day: "하루 한도", month: "월 한도", company: "회사 전체 한도" }[hold],
      )
      // opencode does not try again on a 402.
      return refuse(402, LIMITS[hold])
    }

    const fits = Math.floor((hold.usd - costs(0)) / (costs(1) - costs(0)))
    const most = hold.usd >= costs(wanted) ? wanted : Math.min(wanted, Math.max(SHORT, fits))
    if (provider.kind === "vertex") body.generationConfig = { ...body.generationConfig, maxOutputTokens: most }
    else {
      const name = body.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens"
      delete body.max_tokens
      body[name] = most
    }
    const streamed = provider.kind === "vertex" ? gemini?.[2] === "streamGenerateContent" : Boolean(body.stream)

    const url =
      provider.kind === "openai"
        ? `${provider.url}/chat/completions`
        : `${provider.url ?? `https://${hostOf(provider.location)}`}/v1beta1/projects/${provider.project}/locations/${provider.location}/publishers/google/${rest}${streamed ? "?alt=sse" : ""}`
    const failed = () => hold.done({ calls: 1, failed: 1 }, name)
    const paid = (tokens: Tokens) =>
      hold.done({ calls: 1, cost: costOf(price, tokens), input: tokens.input, output: tokens.output }, name)
    const started = Date.now()
    const res = await provider
      .token()
      .then((token) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
          // What is not streamed is paid for as a whole, whoever still waits for it: it is read to the end to be counted.
          signal: streamed ? req.signal : undefined,
          redirect: "error",
        }),
      )
      .catch((err: Error) => err)
    if (res instanceof Error) {
      // Given up while the model was already at work.
      if (streamed && req.signal.aborted)
        await paid({ ...guess, output: Math.min(most, Math.ceil(((Date.now() - started) / 1000) * SPEED)) })
      else await failed()
      if (!req.signal.aborted) console.error(`relay: ${name}: ${res.message}`)
      return refuse(502, "모델 서비스에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.")
    }
    const headers = new Headers({
      "content-type": res.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    })
    const wait = res.headers.get("retry-after")
    if (wait) headers.set("retry-after", wait)
    if (!res.ok || !res.body) {
      await failed()
      return new Response(res.body, { status: res.status, headers })
    }

    const meter = createMeter(provider.kind)
    // Whether it ends, breaks or is given up, what came until then is counted, and by guess when nothing was reported.
    const settle = () => paid(meter.tokens() ?? { ...guess, output: Math.ceil(meter.bytes() / 4) })
    let settling: Promise<void> | undefined
    const finish = () => (settling ??= settle().catch((err: Error) => console.error(`relay: ${name}: ${err.message}`)))
    if (!streamed) {
      const answer = await res.bytes().catch((err: Error) => err)
      if (!(answer instanceof Error)) meter.read(answer)
      await finish()
      if (answer instanceof Error) return refuse(502, "모델 서비스의 답이 중간에 끊겼어요. 다시 시도해 주세요.")
      return new Response(answer, { status: res.status, headers })
    }
    const reader = res.body.getReader()
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          const part = await reader.read().catch((err: Error) => err)
          if (part instanceof Error) {
            await finish()
            return controller.error(part)
          }
          if (part.done) {
            await finish()
            return controller.close()
          }
          meter.read(part.value)
          controller.enqueue(part.value)
        },
        async cancel(reason) {
          await reader.cancel(reason).catch(() => {})
          await finish()
        },
      }),
      { status: res.status, headers },
    )
  }
}

const list = (value: unknown): any[] => (Array.isArray(value) ? value : value ? [value] : [])
const snake = (value: unknown) => Object.keys(Object(value)).some((key) => key.includes("_"))

/** The pieces of all messages, those a tool answered with included. */
function partsOf(body: Record<string, any>): any[] {
  const parts = [...list(body.contents), ...list(body.systemInstruction)].flatMap((item) => list(item?.parts))
  return [
    ...parts,
    ...parts.flatMap((part) => list(part?.functionResponse?.parts)),
    ...list(body.messages).flatMap((item) => (typeof item?.content === "string" ? [] : list(item?.content))),
  ]
}

/** Names a file by its address in Vertex's words, or one in a bucket in OpenAI's. */
const remote = (part: any) =>
  part?.fileData !== undefined ||
  Object.values(Object(part)).some((value: any) => /^\s*gs:/i.test(String(value?.url ?? value?.file_data ?? "")))

/** About four bytes a token, also in Korean, where a letter takes three. A file costs less for its size. */
function guessTokens(body: Record<string, any>) {
  const files = partsOf(body).flatMap((part) => {
    const data = part?.inlineData?.data ?? part?.image_url?.url ?? part?.file?.file_data ?? part?.input_audio?.data
    return typeof data === "string" && !/^https?:/i.test(data) ? [data.length] : []
  })
  const bytes = Buffer.byteLength(JSON.stringify(body)) - files.reduce((a, b) => a + b, 0)
  return Math.ceil(bytes / 4) + files.reduce((all, size) => all + Math.max(2_000, Math.ceil(size / 500)), 0)
}

function hostOf(location: string) {
  if (location === "global") return "aiplatform.googleapis.com"
  if (location === "eu" || location === "us") return `aiplatform.${location}.rep.googleapis.com`
  return `${location}-aiplatform.googleapis.com`
}

/** Finds the usage in an answer, streamed or whole: the last one says it for all of it. */
function createMeter(kind: Provider["kind"]) {
  const decoder = new TextDecoder()
  let rest = ""
  let bytes = 0
  let found: Tokens | undefined
  const look = (text: string) => {
    if (!text.includes(kind === "vertex" ? "usageMetadata" : "usage")) return
    try {
      found = tokensOf(kind, JSON.parse(text)) ?? found
    } catch {
      // Half of an answer that broke off.
    }
  }
  const line = (text: string) => text.startsWith("data:") && look(text.slice(5))
  return {
    read(part: Uint8Array) {
      bytes += part.length
      rest += decoder.decode(part, { stream: true })
      // An answer that is not streamed is one JSON text over many lines.
      if (!/^\s*(data|event|id|retry)?:/.test(rest)) return
      const lines = rest.split("\n")
      rest = lines.pop()!
      lines.forEach(line)
    },
    tokens() {
      if (/^\s*[{[]/.test(rest)) look(rest)
      else line(rest)
      return found
    },
    bytes: () => bytes,
  }
}

function tokensOf(kind: Provider["kind"], answer: any): Tokens | undefined {
  if (kind === "vertex") {
    const usage = (Array.isArray(answer) ? answer.at(-1) : answer)?.usageMetadata
    if (!usage?.totalTokenCount) return undefined
    return {
      input: (usage.promptTokenCount ?? 0) + (usage.toolUsePromptTokenCount ?? 0),
      cached: usage.cachedContentTokenCount ?? 0,
      output: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    }
  }
  const usage = answer?.usage
  if (!usage) return undefined
  return {
    input: usage.prompt_tokens ?? 0,
    cached: usage.prompt_tokens_details?.cached_tokens ?? 0,
    output: usage.completion_tokens ?? 0,
  }
}
