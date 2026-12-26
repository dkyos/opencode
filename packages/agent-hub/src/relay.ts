/**
 * The only way of the cells to the models. It has the credentials, counts what each person's calls cost and stops them at
 * their limits:
 *
 *   POST /models/<provider>/models/<model>:streamGenerateContent   Gemini on Vertex AI
 *   POST /models/<provider>/chat/completions                       whatever talks like OpenAI
 *
 * Only what is known to be priced goes through: no other addresses, no tools the provider runs and bills by itself, no
 * faster and dearer tier.
 */
import type { Audit } from "./audit"
import type { Member } from "./members"
import { costOf, type Prices, type Tokens } from "./prices"
import { today, type Usage } from "./usage"

export type Provider =
  | { kind: "vertex"; project: string; location: string; /** For tests. */ url?: string; token(): Promise<string> }
  | { kind: "openai"; url: string; token(): Promise<string> }

const MOST = 50 * 1024 ** 2
/** Held for an answer whose length nobody named. */
const ANSWER = 8_192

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
  return async (req, path, member) => {
    const [, id = "", rest = ""] = /^\/models\/([\w.-]+)\/(.+)$/.exec(path) ?? []
    const provider = Object.hasOwn(options.providers, id) ? options.providers[id] : undefined
    if (!provider || req.method !== "POST") return refuse(404, "이 모델 서비스는 쓸 수 없어요.")
    const length = Number(req.headers.get("content-length") ?? NaN)
    if (!(length <= MOST)) return refuse(413, "한 번에 보내는 내용이 너무 커요.")
    const body = (await req.json().catch(() => undefined)) as Record<string, any> | undefined
    if (!body || typeof body !== "object") return refuse(400, "the body is not JSON")

    const gemini = /^models\/([\w.-]+):(streamGenerateContent|generateContent)$/.exec(rest)
    const model =
      provider.kind === "vertex" ? gemini?.[1] : rest === "chat/completions" ? String(body.model) : undefined
    if (!model) return refuse(404, "이 모델 기능은 쓸 수 없어요.")
    const name = `${id}/${model}`
    const price =
      options.models.length && !options.models.includes(name) ? undefined : await options.prices.of(id, model)
    if (!price) return refuse(403, `${model} 모델은 이 회사에서 쓸 수 없어요. 다른 모델을 골라 주세요.`)
    const foreign = ((body.tools as unknown[] | undefined) ?? []).some((tool) =>
      provider.kind === "vertex"
        ? Object.keys(tool as object).some((key) => key !== "functionDeclarations")
        : (tool as { type?: string }).type !== "function",
    )
    if (foreign) return refuse(400, "모델 서비스가 직접 실행하는 도구는 쓸 수 없어요.")
    if (provider.kind === "openai") {
      delete body.service_tier
      delete body.web_search_options
      if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true }
    } else delete body.serviceTier

    const guess = { input: guessTokens(body), cached: 0, output: 0 }
    const asked = Number(
      provider.kind === "vertex"
        ? body.generationConfig?.maxOutputTokens
        : (body.max_completion_tokens ?? body.max_tokens),
    )
    const most = Math.min(ANSWER, asked > 0 ? asked : ANSWER)
    const hold = await options.usage.hold(member, costOf(price, { ...guess, output: most }))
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

    const url =
      provider.kind === "openai"
        ? `${provider.url}/chat/completions`
        : `${provider.url ?? `https://${hostOf(provider.location)}`}/v1beta1/projects/${provider.project}/locations/${provider.location}/publishers/google/${rest}${gemini?.[2] === "streamGenerateContent" ? "?alt=sse" : ""}`
    const failed = () => hold.done({ calls: 1, failed: 1 }, name)
    const res = await provider
      .token()
      .then((token) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
          signal: req.signal,
          redirect: "error",
        }),
      )
      .catch((err: Error) => err)
    if (res instanceof Error) {
      await failed()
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
    const settle = async () => {
      const tokens = meter.tokens() ?? { ...guess, output: Math.ceil(meter.bytes() / 4) }
      await hold.done({ calls: 1, cost: costOf(price, tokens), input: tokens.input, output: tokens.output }, name)
    }
    let settling: Promise<void> | undefined
    const finish = () => (settling ??= settle().catch((err: Error) => console.error(`relay: ${name}: ${err.message}`)))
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

/** About four bytes a token, also in Korean, where a letter takes three. A file is no text: its size says little. */
function guessTokens(body: unknown) {
  let files = 0
  const text = JSON.stringify(body, (key, value) => {
    if (typeof value !== "string" || !(key === "data" || value.startsWith("data:"))) return value
    files++
    return ""
  })
  return Math.ceil(Buffer.byteLength(text) / 4) + files * 2_000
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
