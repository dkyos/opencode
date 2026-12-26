/**
 * Charts in replies: a ```chart block holds JSON like the example server/gateway.ts gives the model. Chart.js' shape
 * ({data: {labels, datasets}}) is read too, since models know it by heart and fall back to it.
 */
export type Series = { name: string; values: (number | null)[] }
export type Chart = { title?: string; unit: string } & (
  | { type: "bar" | "line" | "area"; labels: string[]; series: Series[]; stacked: boolean; horizontal: boolean }
  | { type: "pie"; labels: string[]; series: [Series] }
  | { type: "scatter"; xLabel: string; yLabel: string; groups: { name: string; points: [number, number][] }[] }
)

/** Colors in styles.css (--chart-1…). More series than that are shown as a table, not in repeated colors. */
export const COLORS = 8

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields => (value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const word = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "")

/** "1,200" is a number too; anything else without a value is a gap. */
function number(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string" || !value.trim()) return null
  const parsed = Number(value.replace(/,/g, ""))
  return Number.isFinite(parsed) ? parsed : null
}

function pair(value: unknown): [number, number][] {
  const [x, y] = Array.isArray(value) ? value : [fields(value).x, fields(value).y]
  const point = [number(x), number(y)]
  return point[0] === null || point[1] === null ? [] : [[point[0]!, point[1]!]]
}

/** Nothing when the source is not a chart: the block then shows as code. */
export function parseChart(source: string): Chart | undefined {
  const spec = (() => {
    try {
      return fields(JSON.parse(source))
    } catch {
      return {}
    }
  })()
  const data = fields(spec.data)
  const type = word(spec.type).toLowerCase()
  const common = { title: word(spec.title) || undefined, unit: word(spec.unit) }
  const given = list(spec.series ?? spec.datasets ?? data.series ?? data.datasets).map((item, i) => ({
    name: word(fields(item).name ?? fields(item).label) || `계열 ${i + 1}`,
    data: list(Array.isArray(item) ? item : (fields(item).data ?? fields(item).values)),
  }))
  const raw = given.length ? given : [{ name: common.title ?? "값", data: list(spec.values ?? spec.data) }]

  if (type === "scatter") {
    const groups = raw.map((item) => ({ name: item.name, points: item.data.flatMap(pair) })).filter((item) => item.points.length)
    return groups.length ? { ...common, type, xLabel: word(spec.xLabel) || "x", yLabel: word(spec.yLabel) || "y", groups } : undefined
  }

  const count = Math.max(...raw.map((item) => item.data.length))
  const names = list(spec.labels ?? data.labels).map(word)
  const labels = Array.from({ length: Math.max(count, names.length) }, (_, i) => names[i] ?? String(i + 1))
  const series = raw.map((item) => ({ name: item.name, values: labels.map((_, i) => number(item.data[i])) }))
  if (!series.some((item) => item.values.some((value) => value !== null))) return
  if (type === "pie" || type === "donut" || type === "doughnut") {
    const values = series[0]!.values
    // Shares of a whole need one series without negative parts; anything else compares better as bars.
    if (series.length === 1 && values.every((value) => (value ?? 0) >= 0) && values.some((value) => value))
      return { ...common, type: "pie", labels, series: [series[0]!] }
    return { ...common, type: "bar", labels, series, stacked: false, horizontal: false }
  }
  if (type !== "bar" && type !== "line" && type !== "area") return
  return { ...common, type, labels, series, stacked: spec.stacked === true && series.length > 1, horizontal: spec.horizontal === true }
}

/** The numbers behind a chart, first row the header. */
export function tableOf(chart: Chart): string[][] {
  if (chart.type === "scatter")
    return [
      ["계열", chart.xLabel, chart.yLabel],
      ...chart.groups.flatMap((group) => group.points.map(([x, y]) => [group.name, amount(x), amount(y)])),
    ]
  return [
    ["", ...chart.series.map((item) => item.name)],
    ...chart.labels.map((label, i) => [label, ...chart.series.map((item) => amount(item.values[i] ?? null, chart.unit))]),
  ]
}

const digits = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 })
const small = new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 3 })
const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 2 })

export function amount(value: number | null, unit = "") {
  if (value === null) return "–"
  const text = (Math.abs(value) < 1 ? small : digits).format(value)
  return /^[$₩€£¥]$/.test(unit) ? text.replace(/^-?/, (sign) => sign + unit) : text + unit
}

/** Axis ticks. A unit such as 만원 already counts in ten thousands, so "2만" there would be read wrong. */
export const tickText = (value: number, unit: string, longest: number) =>
  longest >= 10_000 && !/^[천만억조]/.test(unit) ? compact.format(value) : amount(value)

/** Round numbers that cover the range. */
export function ticksOf(low: number, high: number, wanted = 5) {
  const span = high - low || Math.abs(high) || 1
  const power = 10 ** Math.floor(Math.log10(span / wanted))
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((size) => span / size <= wanted) ?? power * 10
  const first = Math.floor(low / step + 1e-9)
  const last = Math.max(first + 1, Math.ceil(high / step - 1e-9))
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}

/** Bars and areas are measured from zero. A line may leave it out when its changes would be too small to see. */
export function rangeOf(values: number[], fromZero: boolean): [number, number] {
  const low = Math.min(...values)
  const high = Math.max(...values)
  const near = Math.max(Math.abs(low), Math.abs(high)) * 0.3
  if (!fromZero && low * high > 0 && high - low < near) return [low, high]
  return [Math.min(0, low), Math.max(0, high)]
}

/** Where each value starts and ends on the axis: from zero, or on top of the series before it. */
export function spansOf(series: Series[], stacked: boolean): ([number, number] | null)[][] {
  const up = new Map<number, number>()
  const down = new Map<number, number>()
  return series.map((item) =>
    item.values.map((value, i) => {
      if (value === null) return null
      if (!stacked) return [0, value]
      const side = value < 0 ? down : up
      const from = side.get(i) ?? 0
      side.set(i, from + value)
      return [from, from + value]
    }),
  )
}

/** Slices past the colors go together, so that no color stands for two things. */
export function slicesOf(labels: string[], values: (number | null)[]) {
  const all = labels.map((label, i) => ({ label, value: values[i] ?? 0 })).filter((slice) => slice.value > 0)
  if (all.length <= COLORS) return all
  const kept = all.toSorted((a, b) => b.value - a.value).slice(0, COLORS - 1)
  const rest = all.filter((slice) => !kept.includes(slice))
  return [...kept, { label: `나머지 ${rest.length}개`, value: rest.reduce((sum, slice) => sum + slice.value, 0) }]
}
