import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { costOf, createPrices } from "../src/prices"
import { createRelay } from "../src/relay"
import { DEFAULTS, today, total } from "../src/usage"
import { hub } from "./fixture"

const seen: { url: URL; headers: Headers; body: any }[] = []
const next: ((req: Request) => Response | Promise<Response>)[] = []
const upstream = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    seen.push({ url: new URL(req.url), headers: req.headers, body: await req.json() })
    return next.shift()!(req)
  },
})
afterAll(() => void upstream.stop(true))
const url = `http://127.0.0.1:${upstream.port}`
const sse = (...parts: unknown[]) =>
  new Response(parts.map((part) => `data: ${JSON.stringify(part)}\r\n\r\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  })
const chat = (input: number, output: number, cached = 0) =>
  sse(
    { choices: [{ delta: { content: "안녕" } }] },
    {
      choices: [],
      usage: { prompt_tokens: input, completion_tokens: output, prompt_tokens_details: { cached_tokens: cached } },
    },
  )

async function setup() {
  const parts = await hub()
  await parts.members.add("a@x.com, b@x.com")
  const [a, b] = [(await parts.members.find("a@x.com"))!, (await parts.members.find("b@x.com"))!]
  const relay = createRelay({
    ...parts,
    models: [],
    prices: createPrices({
      file: join(mkdtempSync(join(tmpdir(), "prices-")), "models.json"),
      own: { ai: { m: { input: 1, output: 10, cache_read: 0.1 } }, vertex: { gem: { input: 2, output: 4 } } },
      url: "http://127.0.0.1:1/none",
    }),
    providers: {
      ai: { kind: "openai", url: `${url}/v1`, token: async () => "real-key" },
      vertex: { kind: "vertex", project: "p", location: "global", url, token: async () => "real-token" },
    },
  })
  const call = (member: typeof a, path: string, body: object, init: RequestInit = {}) => {
    const text = JSON.stringify(body)
    const headers = {
      "content-length": String(Buffer.byteLength(text)),
      authorization: "Bearer cell-key",
      "x-vertex-ai-llm-shared-request-type": "priority",
    }
    return relay(new Request(`http://hub.test${path}`, { method: "POST", body: text, headers, ...init }), path, member)
  }
  const ask = (member: typeof a, body: object = {}) =>
    call(member, "/models/ai/chat/completions", { model: "m", stream: true, messages: [], ...body })
  const spent = async (member: typeof a) => total(await parts.usage.read(member.cell))
  return { ...parts, a, b, call, ask, spent }
}

test("a call goes on with the hub's credentials and is counted for its person", async () => {
  const { a, b, ask, spent } = await setup()
  next.push(() => chat(1_000_000, 100_000, 500_000))
  const res = await ask(a, { service_tier: "priority" })
  expect(await res.text()).toContain("안녕")
  const last = seen.at(-1)!
  expect(last.headers.get("authorization")).toBe("Bearer real-key")
  expect(last.body).toMatchObject({ stream_options: { include_usage: true } })
  expect(last.body.service_tier).toBeUndefined()
  expect(await spent(a)).toMatchObject({ calls: 1, input: 1_000_000, output: 100_000, cost: 0.5 + 0.05 + 1 })
  expect((await spent(b)).calls).toBe(0)
})

test("Gemini on Vertex: thinking is paid for, and the last count is the one for all", async () => {
  const { a, call, spent } = await setup()
  next.push(() =>
    sse(
      { usageMetadata: { promptTokenCount: 10, totalTokenCount: 10 } },
      {
        usageMetadata: {
          promptTokenCount: 1_000_000,
          candidatesTokenCount: 250_000,
          thoughtsTokenCount: 250_000,
          totalTokenCount: 1_500_000,
        },
      },
    ),
  )
  await (
    await call(a, "/models/vertex/models/gem:streamGenerateContent", { contents: [], serviceTier: "priority" })
  ).text()
  const last = seen.at(-1)!
  expect(last.url.pathname + last.url.search).toBe(
    "/v1beta1/projects/p/locations/global/publishers/google/models/gem:streamGenerateContent?alt=sse",
  )
  expect(last.headers.get("x-vertex-ai-llm-shared-request-type")).toBeNull()
  expect(last.body.serviceTier).toBeUndefined()
  expect((await spent(a)).cost).toBe(4)
  // Not streamed, the answer is one JSON over many lines.
  next.push(
    () =>
      new Response(JSON.stringify({ usageMetadata: { promptTokenCount: 500_000, totalTokenCount: 500_000 } }, null, 2)),
  )
  await (await call(a, "/models/vertex/models/gem:generateContent", { contents: [] })).text()
  expect((await spent(a)).cost).toBe(5)
})

test("at the limit nothing goes out any more, also not many calls at once", async () => {
  const { a, b, ask, usage, audit, members, spent } = await setup()
  await usage.change({ ...DEFAULTS, day: 1 })
  const before = seen.length
  // Each is held at 0.4 dollars and costs 0.1: two fit beside each other.
  for (let i = 0; i < 8; i++) next.push(() => chat(0, 10_000))
  const many = await Promise.all(
    Array.from({ length: 8 }, () =>
      ask(a, { max_tokens: 8_000, messages: [{ role: "user", content: "x".repeat(1_280_000) }] }),
    ),
  )
  expect(many.map((res) => res.status).filter((status) => status === 200)).toHaveLength(2)
  const refused = many.find((res) => res.status === 402)!
  expect(((await refused.json()) as { error: { message: string } }).error.message).toContain("오늘 쓸 수 있는 한도")
  await Promise.all(many.filter((res) => res.status === 200).map((res) => res.text()))
  expect(seen.length - before).toBe(2)
  next.length = 0
  expect(await spent(a)).toMatchObject({ calls: 2, refused: 6, cost: 0.2 })
  expect((await audit.list()).filter((item) => item.act === "limit.hit")).toHaveLength(1)
  // Somebody else goes on, and so does a person with more.
  next.push(
    () => chat(1, 1),
    () => chat(1, 1),
  )
  expect((await ask(b)).status).toBe(200)
  await usage.add(a, { cost: 5 })
  expect((await ask(a)).status).toBe(402)
  expect((await ask(await members.change("a@x.com", { limits: { day: 10 } }))).status).toBe(200)
  // The company's is for all together.
  await usage.change({ ...DEFAULTS, company: 1 })
  expect(((await (await ask(b)).json()) as any).error.message).toContain("회사 전체")
})

test("an answer that is given up is paid for, a failed call is not", async () => {
  const { a, ask, spent } = await setup()
  next.push(
    () =>
      new Response(
        new ReadableStream({
          async pull(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "x".repeat(400) } }] })}\n\n`,
              ),
            )
            await Bun.sleep(5)
          },
        }),
      ),
  )
  const reader = (await ask(a)).body!.getReader()
  await reader.read()
  await reader.cancel()
  const once = await spent(a)
  expect(once.calls).toBe(1)
  expect(once.cost).toBeGreaterThan(0)
  next.push(() => Response.json({ error: { message: "busy" } }, { status: 503 }))
  expect((await ask(a)).status).toBe(503)
  expect(await spent(a)).toMatchObject({ calls: 2, failed: 1, cost: once.cost })
})

test("long answers at once stay below the limit together, and get shorter as little is left", async () => {
  const { a, call, usage, spent } = await setup()
  await usage.change({ ...DEFAULTS, day: 5 })
  const before = seen.length
  // As opencode asks. Every answer is as long as it may be: 4 dollars a million.
  const answer = () => {
    const most = seen.at(-1)!.body.generationConfig.maxOutputTokens as number
    return Response.json({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: most, totalTokenCount: most } })
  }
  for (let i = 0; i < 100; i++) next.push(answer)
  const body = { contents: [], generationConfig: { maxOutputTokens: 1_000_000, candidateCount: 8 } }
  const many = await Promise.all(Array.from({ length: 100 }, () => call(a, "/models/vertex/models/gem:generateContent", body)))
  next.length = 0
  const sent = seen.slice(before).map((item) => item.body.generationConfig)
  expect(sent.length).toBeGreaterThan(10)
  expect(sent.length).toBeLessThan(100)
  expect(many.filter((res) => res.status === 402)).toHaveLength(100 - sent.length)
  expect(Math.min(...sent.map((item) => item.maxOutputTokens))).toBeGreaterThanOrEqual(8_192)
  expect(sent.every((item) => item.candidateCount === undefined)).toBe(true)
  expect((await spent(a)).cost).toBeLessThanOrEqual(5.001)
})

test("with enough left an answer is as long as it was asked for, and has an end when nobody named one", async () => {
  const { a, ask } = await setup()
  for (const [body, limit] of [
    [{ max_tokens: 65_536 }, { max_tokens: 65_536 }],
    [{ max_completion_tokens: 10, max_tokens: 99_999, n: 5 }, { max_completion_tokens: 10 }],
    [{}, { max_tokens: 32_768 }],
  ] as const) {
    next.push(() => chat(1, 1))
    await (await ask(a, body)).text()
    const { max_tokens, max_completion_tokens, n } = seen.at(-1)!.body
    expect({ max_tokens, max_completion_tokens, n }).toEqual({ max_tokens: undefined, max_completion_tokens: undefined, n: undefined, ...limit })
  }
})

test("a call given up before its answer began is paid for", async () => {
  const { a, call, spent } = await setup()
  const giveUp = async (path: string) => {
    const [stop, reached, go] = [new AbortController(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    next.push(async () => {
      reached.resolve()
      await go.promise
      return Response.json({ usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 0, totalTokenCount: 1_000_000 } })
    })
    const answer = call(a, path, { contents: [{ parts: [{ text: "x".repeat(4_000_000) }] }] }, { signal: stop.signal })
    await reached.promise
    stop.abort()
    if (path.endsWith(":generateContent")) go.resolve()
    await answer
    go.resolve()
  }
  // The prompt, by guess: a million tokens for 2 dollars.
  await giveUp("/models/vertex/models/gem:streamGenerateContent")
  const once = await spent(a)
  expect(once).toMatchObject({ calls: 1, failed: 0 })
  expect(once.cost).toBeCloseTo(2, 1)
  // Not streamed it is counted to the end, whoever waits for it.
  await giveUp("/models/vertex/models/gem:generateContent")
  expect((await spent(a)).cost).toBeCloseTo(once.cost + 2, 5)
})

test("no file by its address, and no name in a spelling that is not looked at", async () => {
  const { a, call, ask } = await setup()
  const before = seen.length
  const file = { mimeType: "video/mp4", fileUri: "gs://p-cells/other" }
  const vertex = (body: object) => call(a, "/models/vertex/models/gem:generateContent", body)
  for (const body of [
    { contents: [{ parts: [{ fileData: file }] }] },
    { contents: { parts: { fileData: file } } },
    { contents: [{ parts: [{ file_data: file }] }] },
    { contents: [{ parts: [{ functionResponse: { name: "x", response: {}, parts: [{ fileData: file }] } }] }] },
    { systemInstruction: { parts: [{ fileData: file }] }, contents: [] },
    { contents: [], service_tier: "priority" },
    { contents: [], generation_config: { max_output_tokens: 1 } },
    { contents: [], generationConfig: { candidate_count: 8 } },
    { contents: [], tools: { googleSearch: {} } },
  ])
    expect((await vertex(body)).status).toBe(400)
  const image = (url: string) => ask(a, { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }] })
  expect((await image("gs://p-cells/other")).status).toBe(400)
  expect(seen.length).toBe(before)

  // The same words in what a tool was given or said are only words.
  next.push(() => Response.json({}))
  const args = { fileData: file, service_tier: "x" }
  expect((await vertex({ contents: [{ parts: [{ functionCall: { name: "x", args } }, { text: "gs://a" }] }] })).status).toBe(200)
  next.push(() => chat(1, 1))
  expect((await image("data:image/png;base64,AAAA")).status).toBe(200)
})

test("one person's bodies cannot fill the memory", async () => {
  const { a, b, ask } = await setup()
  const go = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  next.push(async () => {
    reached.resolve()
    await go.promise
    return chat(1, 1)
  })
  const image = (size: number) => ({ messages: [{ content: [{ image_url: { url: `data:,${"x".repeat(size)}` } }] }] })
  const first = ask(a, image(30 * 1024 ** 2))
  await reached.promise
  const second = await ask(a, image(30 * 1024 ** 2))
  expect([second.status, second.headers.get("retry-after")]).toEqual([429, "2"])
  next.push(() => chat(1, 1))
  expect((await ask(b)).status).toBe(200)
  go.resolve()
  expect((await first).status).toBe(200)
  next.push(() => chat(1, 1))
  expect((await ask(a, image(30 * 1024 ** 2))).status).toBe(200)
})

test("only priced models, known addresses and the agent's own tools go through", async () => {
  const { a, call, ask } = await setup()
  const before = seen.length
  expect((await ask(a, { model: "secret-model" })).status).toBe(403)
  for (const path of [
    "/models/other/chat/completions",
    "/models/ai/embeddings",
    "/models/ai/../../admin",
    "/models/vertex/models/gem:predict",
    "/models/vertex/models/../x:generateContent",
    "/models/constructor/chat/completions",
  ])
    expect((await call(a, path, { model: "m" })).status).toBe(404)
  expect((await call(a, "/models/vertex/models/gem:generateContent", { tools: [{ googleSearch: {} }] })).status).toBe(
    400,
  )
  expect((await ask(a, { tools: [{ type: "web_search" }] })).status).toBe(400)
  expect(seen.length).toBe(before)
})

test("a long prompt costs what its tier says", () => {
  const price = { input: 1, output: 1, tiers: [{ input: 2, output: 3, tier: { type: "context", size: 200_000 } }] }
  expect(costOf(price, { input: 100_000, cached: 0, output: 0 })).toBe(0.1)
  expect(costOf(price, { input: 1_000_000, cached: 0, output: 1_000_000 })).toBe(5)
  expect(today()).toMatch(/^\d{4}-\d\d-\d\d$/)
})
