import type { ModelInfo } from "@opencode/client"

/** What the example call reads and writes. An agent makes several of them per request. */
export const EXAMPLE = { input: 10_000, output: 1_000 }

/** US dollars per million tokens. The server lists a model without a known price as costing nothing. */
export function priceOf(model: ModelInfo) {
  const base = model.cost.find((cost) => !cost.tier)
  if (!base || (base.input === 0 && base.output === 0)) return undefined
  return {
    input: base.input,
    output: base.output,
    cacheRead: base.cache.read,
    example: (base.input * EXAMPLE.input + base.output * EXAMPLE.output) / 1_000_000,
    long: model.cost.flatMap((cost) => (cost.tier ? [{ size: cost.tier.size, input: cost.input, output: cost.output }] : [])),
  }
}
export type Price = NonNullable<ReturnType<typeof priceOf>>

/** Won, or dollars while there is no exchange rate. */
export function money(usd: number, krw: number | undefined) {
  if (krw === undefined) return `$${usd.toLocaleString("en-US", { maximumFractionDigits: 4 })}`
  const won = usd * krw
  return `₩${won.toLocaleString("ko-KR", { maximumFractionDigits: won < 10 ? 1 : 0 })}`
}

export function times(ratio: number) {
  if (ratio < 1.05) return "최저가"
  return `최저가의 ${ratio.toLocaleString("ko-KR", { maximumFractionDigits: ratio < 10 ? 1 : 0 })}배`
}
