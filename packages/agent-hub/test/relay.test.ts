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
