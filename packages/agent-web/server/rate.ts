/**
 * Won per US dollar, for the prices in the settings: the European Central Bank's daily rate, from frankfurter.dev, which
 * needs no key and is told nothing about the user.
 *
 *   GET  /agent-api/rate    { krw, date }, asked for again after 12 hours
 *   POST /agent-api/rate    the same, asked for now
 */
export const RATE = "/agent-api/rate"
export type Rate = { krw: number; date: string }

const SOURCE = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW"
const KEEP = 12 * 60 * 60 * 1000

export function createRate(source = SOURCE) {
  let known: { rate: Rate; at: number } | undefined
  return async function handle(req: Request): Promise<Response> {
    if (req.method !== "GET" && req.method !== "POST")
      return Response.json({ error: "method not allowed" }, { status: 405 })
    if (req.method === "GET" && known && Date.now() - known.at < KEEP) return answer(known.rate)
    const rate = await fetch(source, { signal: AbortSignal.timeout(8000) })
      .then(async (res) => (res.ok ? parseRate(await res.json()) : undefined))
      .catch(() => undefined)
    if (rate) known = { rate, at: Date.now() }
    // Yesterday's rate is still a fair one to show, but whoever asks for a new one is told there is none.
    if (!rate && known && req.method === "GET") return answer(known.rate)
    if (!rate) return Response.json({ error: "no exchange rate" }, { status: 502 })
    return answer(rate)
  }
}

const answer = (rate: Rate) => Response.json(rate, { headers: { "cache-control": "no-store" } })

export function parseRate(body: unknown): Rate | undefined {
  const { date, rates } = (body ?? {}) as { date?: unknown; rates?: { KRW?: unknown } }
  const krw = rates?.KRW
  if (typeof krw !== "number" || !(krw > 0) || typeof date !== "string") return undefined
  return { krw, date }
}
