/**
 * What a call costs, by the prices of models.dev or by those the settings of a provider name. A model without a price is
 * not offered: nothing could hold it to a limit.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"

/** US dollars per million tokens. */
export type Price = { input: number; output: number; cache_read?: number; cache_write?: number }
type Listed = Price & { tiers?: (Price & { tier: { type: string; size: number } })[]; context_over_200k?: Price }
type Catalog = Record<string, { models: Record<string, { cost?: Listed }> }>
/** `input` holds the cached ones too, `output` the thinking. */
export type Tokens = { input: number; cached: number; written?: number; output: number }

const DAY = 24 * 60 * 60_000

export function createPrices(options: { file: string; own: Record<string, Record<string, Price>>; url?: string }) {
  let catalog: Catalog = existsSync(options.file) ? JSON.parse(readFileSync(options.file, "utf8")) : {}
  let read = 0
  let reading: Promise<void> | undefined

  /** On a failure the prices known before go on being used. */
  const refresh = () =>
    (reading ??= fetch(options.url ?? "https://models.dev/api.json", { signal: AbortSignal.timeout(20_000) })
      .then(async (res) => {
        if (!res.ok) throw new Error(`models.dev answered ${res.status}`)
        catalog = (await res.json()) as Catalog
        writeFileSync(options.file, JSON.stringify(catalog))
        read = Date.now()
      })
      .catch((err: Error) => {
        console.error(`prices: ${err.message}`)
        read = Date.now() - DAY + 10 * 60_000
      })
      .finally(() => (reading = undefined)))

  return {
    async of(provider: string, model: string): Promise<Listed | undefined> {
      const own = options.own[provider]?.[model]
      if (own) return own
      const known = () => catalog[provider]?.models[model]?.cost
      if (Date.now() - read > DAY) {
        const fresh = refresh()
        if (!known()) await fresh
      }
      const cost = known()
      return cost && (cost.input > 0 || cost.output > 0) ? cost : undefined
    },
  }
}
export type Prices = ReturnType<typeof createPrices>

export function costOf(price: Listed, tokens: Tokens) {
  const tiers = (price.tiers ?? [])
    .filter((item) => item.tier.type === "context" && tokens.input > item.tier.size)
    .sort((a, b) => b.tier.size - a.tier.size)
  const at = tiers[0] ?? (tokens.input > 200_000 && !price.tiers ? price.context_over_200k : undefined) ?? price
  const written = tokens.written ?? 0
  const plain = Math.max(0, tokens.input - tokens.cached - written)
  return (
    (plain * at.input +
      tokens.cached * (at.cache_read ?? at.input) +
      written * (at.cache_write ?? at.input) +
      tokens.output * at.output) /
    1_000_000
  )
}
