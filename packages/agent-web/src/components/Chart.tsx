import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { amount, COLORS, parseChart, rangeOf, slicesOf, spansOf, tableOf, ticksOf, tickText, type Chart } from "../chart"

const HEIGHT = 260
const FONT = 12
const color = (index: number) => `var(--chart-${index + 1})`
/** Close enough to leave room by: Hangul is as wide as it is tall, the rest a bit over half. */
const widthOf = (text: string) => [...text].reduce((sum, char) => sum + (char > "\u1100" ? FONT : FONT * 0.6), 0)
const cut = (text: string, room: number) => {
  if (widthOf(text) <= room) return text
  const chars = [...text]
  while (chars.length > 1 && widthOf(chars.join("")) + FONT > room) chars.pop()
  return `${chars.join("")}…`
}

type Row = { name: string; value: string; color: string }
type Tip = { x: number; y: number; title?: string; rows: Row[] }

/** A ```chart block: drawn, with its numbers one click away. */
export function ChartBlock({ source, open }: { source: string; open: boolean }) {
  const chart = useMemo(() => (open ? undefined : parseChart(source)), [source, open])
  const [asTable, setAsTable] = useState(false)
  const [copied, setCopied] = useState(false)
  if (open)
    return (
      <div className="chart chart-wait">
        <span className="shimmer">차트를 그리는 중</span>
      </div>
    )
  if (!chart)
    return (
      <div className="code-block">
        <div className="code-head">
          <span>chart</span>
        </div>
        <pre>
          <code>{source}</code>
        </pre>
      </div>
    )
  const names = chart.type === "scatter" ? chart.groups.map((group) => group.name) : chart.type === "pie" ? [] : chart.series.map((item) => item.name)
  const drawable = names.length <= COLORS
  const table = tableOf(chart)
  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">
          {chart.title}
          {chart.unit ? <small>단위: {chart.unit}</small> : null}
        </span>
        {drawable ? (
          <button className="code-btn" onClick={() => setAsTable(!asTable)}>
            {asTable ? "차트" : "표"}
          </button>
        ) : null}
        <button
          className="code-btn"
          title="표로 복사 (스프레드시트에 붙여 넣기)"
          onClick={() =>
            void navigator.clipboard.writeText(table.map((row) => row.join("\t")).join("\n")).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          {copied ? "복사됨" : "복사"}
        </button>
      </figcaption>
      {asTable || !drawable ? (
        <div className="chart-table">
          <table>
            <thead>
              <tr>
                {table[0]!.map((cell, i) => (
                  <th key={i}>{cell}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.slice(1).map((row, i) => (
                <tr key={i}>
                  {row.map((cell, k) => (
                    <td key={k}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          {names.length > 1 ? (
            <ul className="chart-legend">
              {names.map((name, i) => (
                <li key={i}>
                  <Key shape={chart.type === "scatter" ? i : undefined} line={chart.type === "line"} color={color(i)} />
                  {name}
                </li>
              ))}
            </ul>
          ) : null}
          {chart.type === "pie" ? <Pie chart={chart} /> : chart.type === "scatter" ? <Scatter chart={chart} /> : <Plot chart={chart} />}
        </>
      )}
    </figure>
  )
}

function Key({ color: fill, line, shape }: { color: string; line?: boolean; shape?: number }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      {shape !== undefined ? (
        <path d={mark(shape, 6, 6)} fill={fill} />
      ) : line ? (
        <path d="M0 6h12" stroke={fill} strokeWidth="2" />
      ) : (
        <rect x="1" y="1" width="10" height="10" rx="2.5" fill={fill} />
      )}
    </svg>
  )
}

/** Sizes the drawing to its column and shows the tip; `at` finds what is under the pointer. */
function Stage({
  label,
  height,
  count,
  at,
  tip,
  children,
}: {
  label: string
  height: (width: number) => number
  /** How many things the arrow keys go through. */
  count: number
  at: (x: number, y: number, width: number) => number | undefined
  tip: (index: number, width: number) => Tip
  children: (width: number, active: number | undefined) => ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [active, setActive] = useState<number>()
  useLayoutEffect(() => {
    const el = box.current!
    const measure = () => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const tall = height(width || 640)
  const shown = active !== undefined && active < count && width ? tip(active, width) : undefined
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const area = e.currentTarget.getBoundingClientRect()
    setActive(at(e.clientX - area.left, e.clientY - area.top, width))
  }
  const step = (e: KeyboardEvent) => {
    if (e.key === "Escape") return setActive(undefined)
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!by) return
    e.preventDefault()
    setActive(active === undefined ? 0 : (active + by + count) % count)
  }
  return (
    <div ref={box} className="chart-stage" style={{ height: tall }}>
      {width ? (
        <svg
          width={width}
          height={tall}
          role="img"
          aria-label={label}
          tabIndex={0}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(undefined)}
          onBlur={() => setActive(undefined)}
          onKeyDown={step}
        >
          {children(width, active)}
        </svg>
      ) : null}
      {shown ? (
        <div
          className="chart-tip"
          role="status"
          style={{
            top: Math.max(0, shown.y),
            ...(shown.x > width / 2 ? { right: width - shown.x + 12 } : { left: shown.x + 12 }),
          }}
        >
          {shown.title ? <div className="chart-tip-title">{shown.title}</div> : null}
          {shown.rows.map((row, i) => (
            <div key={i} className="chart-tip-row">
              <i style={{ background: row.color }} />
              <b>{row.value}</b>
              <span>{row.name}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Bars, lines and areas. */
function Plot({ chart }: { chart: Extract<Chart, { labels: string[]; stacked: boolean }> }) {
  const { labels, series, stacked, unit } = chart
  const bars = chart.type === "bar"
  const spans = useMemo(() => spansOf(series, stacked), [series, stacked])
  const ends = spans.flat().flatMap((span) => (span ? [span[1]] : []))
  const ticks = ticksOf(...rangeOf(ends, chart.type !== "line"))
  const longest = Math.max(...ticks.map(Math.abs))
  const tickLabels = ticks.map((tick) => tickText(tick, unit, longest))
  const tickRoom = Math.max(...tickLabels.map(widthOf)) + 10
  const labelRoom = Math.max(...labels.map(widthOf))
  const single = bars && series.length === 1 && ends.every((value) => value >= 0)
  const valueRoom = Math.max(...ends.map((value) => widthOf(amount(value))))
  const side = bars && !stacked ? series.length : 1

  const layout = (width: number) => {
    // Names too long to stand under their columns get a row each instead.
    const flat = bars && (chart.horizontal || (labels.length <= 24 && labelRoom + 6 > (width - tickRoom) / labels.length && labelRoom > 60))
    const left = flat ? Math.min(labelRoom, width * 0.35) + 10 : tickRoom
    const right = flat ? (single ? valueRoom + 10 : 14) : 6
    const top = flat ? 4 : single ? 20 : 8
    const height = flat ? labels.length * Math.max(30, side * 14 + 12) + top + 24 : HEIGHT
    const across = flat ? height - top - 24 : width - left - right
    const along = flat ? width - left - right : height - top - 24
    const band = across / labels.length
    const share = (value: number) => (value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)
    return {
      flat,
      left,
      right,
      top,
      height,
      band,
      value: (value: number) => (flat ? left + share(value) * along : top + (1 - share(value)) * along),
      middle: (index: number) => (flat ? top : left) + band * (index + 0.5),
    }
  }

  return (
    <Stage
      label={`${chart.title ?? "차트"}: ${series.map((item) => item.name).join(", ")}. 화살표 키로 값을 읽을 수 있어요.`}
      height={(width) => layout(width).height}
      count={labels.length}
      at={(x, y, width) => {
        const at = layout(width)
        const index = Math.floor((at.flat ? y - at.top : x - at.left) / at.band)
        return Math.min(labels.length - 1, Math.max(0, index))
      }}
      tip={(index, width) => {
        const at = layout(width)
        return {
          x: at.flat ? Math.min(width * 0.6, at.left + 40) : at.middle(index),
          y: at.flat ? at.middle(index) + at.band / 2 : at.top,
          title: labels[index],
          rows: series.map((item, i) => ({ name: item.name, value: amount(item.values[index] ?? null, unit), color: color(i) })),
        }
      }}
    >
      {(width, active) => {
        const at = layout(width)
        const thick = Math.max(1, Math.min(24, (at.band * 0.72) / side - (side > 1 ? 2 : 0)))
        const every = Math.ceil((labelRoom + 10) / at.band)
        const labelled = single && (at.flat || (valueRoom + 4 < at.band && labels.length <= 12))
        return (
          <>
            {ticks.map((tick, i) => {
              const pos = at.value(tick)
              const line = tick === 0 ? "chart-base" : "chart-grid"
              return at.flat ? (
                <g key={tick}>
                  <line className={line} x1={pos} x2={pos} y1={at.top} y2={at.height - 24} />
                  <text x={pos} y={at.height - 7} textAnchor="middle">
                    {tickLabels[i]}
                  </text>
                </g>
              ) : (
                <g key={tick}>
                  <line className={line} x1={at.left} x2={width - at.right} y1={pos} y2={pos} />
                  <text x={at.left - 8} y={pos + 4} textAnchor="end">
                    {tickLabels[i]}
                  </text>
                </g>
              )
            })}
            {labels.map((label, i) =>
              at.flat ? (
                <text key={i} x={at.left - 8} y={at.middle(i) + 4} textAnchor="end">
                  {cut(label, at.left - 10)}
                </text>
              ) : i % every === 0 ? (
                <text key={i} x={at.middle(i)} y={at.height - 7} textAnchor="middle">
                  {cut(label, Math.max(at.band * every, 40))}
                </text>
              ) : null,
            )}
            {!bars && active !== undefined ? (
              <line className="chart-cross" x1={at.middle(active)} x2={at.middle(active)} y1={at.top} y2={at.height - 24} />
            ) : null}
            {spans.map((row, s) =>
              bars ? (
                <g key={s} fill={color(s)}>
                  {row.map((span, i) => {
                    if (!span || span[0] === span[1]) return null
                    const total = side * thick + (side - 1) * 2
                    const outer = !stacked || !spans.slice(s + 1).some((later) => later[i] && later[i][1] !== later[i][0] && later[i][1] > later[i][0] === span[1] > span[0])
                    return (
                      <path
                        key={i}
                        opacity={active === undefined || active === i ? 1 : 0.55}
                        d={bar(at.flat, at.value(span[0]), at.value(span[1]), at.middle(i) - total / 2 + (stacked ? 0 : s * (thick + 2)), thick, outer, span[0] !== 0)}
                      />
                    )
                  })}
                </g>
              ) : (
                <Line
                  key={s}
                  color={color(s)}
                  filled={chart.type === "area"}
                  active={active}
                  points={row.map((span, i) => span && { x: at.middle(i), y: at.value(span[1]), base: at.value(span[0]) })}
                />
              ),
            )}
            {labelled
              ? spans[0]!.map((span, i) =>
                  span ? (
                    <text
                      key={i}
                      className="chart-value"
                      x={at.flat ? at.value(span[1]) + 6 : at.middle(i)}
                      y={at.flat ? at.middle(i) + 4 : at.value(span[1]) - 6}
                      textAnchor={at.flat ? "start" : "middle"}
                    >
                      {amount(span[1])}
                    </text>
                  ) : null,
                )
              : null}
          </>
        )
      }}
    </Stage>
  )
}

/** Square where it starts and round where it ends. A part on top of another leaves a gap between them. */
function bar(flat: boolean, from: number, to: number, cross: number, thick: number, round: boolean, gap: boolean) {
  const way = Math.sign(to - from)
  const start = gap && Math.abs(to - from) > 3 ? from + way * 2 : from
  const r = round ? Math.min(4, thick / 2, Math.abs(to - start)) : 0
  const at = (along: number, across: number) => (flat ? `${along} ${across}` : `${across} ${along}`)
  const far = cross + thick
  return `M${at(start, cross)}L${at(to - way * r, cross)}Q${at(to, cross)} ${at(to, cross + r)}L${at(to, far - r)}Q${at(to, far)} ${at(to - way * r, far)}L${at(start, far)}Z`
}

type Spot = { x: number; y: number; base: number }

function Line({ points, color: stroke, filled, active }: { points: (Spot | null)[]; color: string; filled: boolean; active?: number }) {
  // A gap in the data is a gap in the line.
  const runs = points.reduce<Spot[][]>((all, spot, i) => {
    if (!spot) return all
    if (!points[i - 1]) return [...all, [spot]]
    all.at(-1)!.push(spot)
    return all
  }, [])
  const path = (spots: Spot[], key: "y" | "base") => spots.map((spot) => `${spot.x} ${spot[key]}`).join("L")
  const dots = [...runs.filter((run) => run.length === 1).map((run) => run[0]!), runs.at(-1)?.at(-1), active === undefined ? null : points[active]]
  return (
    <g>
      {filled ? runs.map((run, i) => <path key={i} d={`M${path(run, "y")}L${path(run.toReversed(), "base")}Z`} fill={stroke} opacity="0.12" />) : null}
      <path d={runs.map((run) => `M${path(run, "y")}`).join("")} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {dots.map((spot, i) => (spot ? <circle key={i} className="chart-dot" cx={spot.x} cy={spot.y} r="5" fill={stroke} /> : null))}
    </g>
  )
}

/** Shapes besides colors: points of any two groups can lie next to each other. */
function mark(shape: number, x: number, y: number) {
  const r = 4.5
  if (shape % 4 === 1) return `M${x - 4} ${y - 4}h8v8h-8Z`
  if (shape % 4 === 2) return `M${x} ${y - 5}L${x + 5} ${y + 4}H${x - 5}Z`
  if (shape % 4 === 3) return `M${x} ${y - 5.5}L${x + 5.5} ${y}L${x} ${y + 5.5}L${x - 5.5} ${y}Z`
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
}

/** Positions, not lengths: these axes need no zero. */
const around = (values: number[]) => ticksOf(Math.min(...values), Math.max(...values))

function Scatter({ chart }: { chart: Extract<Chart, { type: "scatter" }> }) {
  const points = chart.groups.flatMap((group, i) => group.points.map(([x, y]) => ({ x, y, group: i })))
  const xs = around(points.map((point) => point.x))
  const ys = around(points.map((point) => point.y))
  const text = (ticks: number[], tick: number) =>
    // Years are no amounts: 2024, not 2,024.
    ticks.every((value) => value >= 1900 && value <= 2100) ? String(tick) : tickText(tick, "", Math.max(...ticks.map(Math.abs)))
  const left = Math.max(...ys.map((tick) => widthOf(text(ys, tick)))) + 10
  const top = 24
  const bottom = HEIGHT + 16 - 42
  const place = (point: { x: number; y: number }, width: number) => ({
    x: left + ((point.x - xs[0]!) / (xs.at(-1)! - xs[0]!)) * (width - left - 20),
    y: bottom - ((point.y - ys[0]!) / (ys.at(-1)! - ys[0]!)) * (bottom - top),
  })
  return (
    <Stage
      label={`${chart.title ?? "산점도"}: ${chart.xLabel}, ${chart.yLabel}. 화살표 키로 값을 읽을 수 있어요.`}
      height={() => HEIGHT + 16}
      count={points.length}
      at={(x, y, width) => {
        const near = points
          .map((point, index) => ({ index, far: Math.hypot(place(point, width).x - x, place(point, width).y - y) }))
          .reduce((best, next) => (next.far < best.far ? next : best))
        return near.far < 28 ? near.index : undefined
      }}
      tip={(index, width) => {
        const point = points[index]!
        const name = chart.groups[point.group]!.name
        return {
          ...place(point, width),
          title: chart.groups.length > 1 ? name : undefined,
          rows: [
            { name: chart.xLabel, value: xs.every((v) => v >= 1900 && v <= 2100) ? String(point.x) : amount(point.x), color: color(point.group) },
            { name: chart.yLabel, value: amount(point.y), color: color(point.group) },
          ],
        }
      }}
    >
      {(width, active) => (
        <>
          <text x={0} y={12}>
            {chart.yLabel}
          </text>
          <text x={width - 6} y={HEIGHT + 12} textAnchor="end">
            {chart.xLabel}
          </text>
          {ys.map((tick) => {
            const { y } = place({ x: 0, y: tick }, width)
            return (
              <g key={tick}>
                <line className={tick === ys[0] ? "chart-base" : "chart-grid"} x1={left} x2={width - 6} y1={y} y2={y} />
                <text x={left - 8} y={y + 4} textAnchor="end">
                  {text(ys, tick)}
                </text>
              </g>
            )
          })}
          {xs.map((tick) => (
            <text key={tick} x={place({ x: tick, y: 0 }, width).x} y={bottom + 18} textAnchor="middle">
              {text(xs, tick)}
            </text>
          ))}
          {points.map((point, i) => {
            const { x, y } = place(point, width)
            return <path key={i} className="chart-dot" d={mark(point.group, x, y)} fill={color(point.group)} opacity={active === undefined || active === i ? 1 : 0.55} />
          })}
        </>
      )}
    </Stage>
  )
}

function Pie({ chart }: { chart: Extract<Chart, { type: "pie" }> }) {
  const slices = slicesOf(chart.labels, chart.series[0].values)
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)
  const share = (value: number) => `${amount(Math.round((value / total) * 1000) / 10)}%`
  const size = 200
  const starts = slices.map((_, i) => slices.slice(0, i).reduce((sum, slice) => sum + slice.value, 0) / total)
  const inside = (turn: number, r: number) => {
    const angle = turn * 2 * Math.PI - Math.PI / 2
    return `${size / 2 + r * Math.cos(angle)} ${size / 2 + r * Math.sin(angle)}`
  }
  const ring = (from: number, to: number) => {
    // An arc cannot end where it starts, so a whole ring stops just short of it.
    const end = Math.min(to, from + 0.9999)
    const large = end - from > 0.5 ? 1 : 0
    return `M${inside(from, 96)}A96 96 0 ${large} 1 ${inside(end, 96)}L${inside(end, 62)}A62 62 0 ${large} 0 ${inside(from, 62)}Z`
  }
  return (
    <div className="chart-pie">
      <Stage
        label={`${chart.title ?? "비율"}: ${slices.map((slice) => `${slice.label} ${share(slice.value)}`).join(", ")}`}
        height={() => size}
        count={slices.length}
        at={(x, y) => {
          const far = Math.hypot(x - size / 2, y - size / 2)
          if (far < 50 || far > 104) return
          const turn = (Math.atan2(y - size / 2, x - size / 2) / (2 * Math.PI) + 1.25) % 1
          return starts.findLastIndex((start) => start <= turn)
        }}
        tip={(index) => ({
          x: size / 2,
          y: size - 12,
          title: slices[index]!.label,
          rows: [{ name: share(slices[index]!.value), value: amount(slices[index]!.value, chart.unit), color: color(index) }],
        })}
      >
        {(_, active) => (
          <>
            {slices.map((slice, i) => (
              <path
                key={i}
                className={slices.length > 1 ? "chart-slice" : undefined}
                d={ring(starts[i]!, starts[i]! + slice.value / total)}
                fill={color(i)}
                opacity={active === undefined || active === i ? 1 : 0.55}
              />
            ))}
            <text className="chart-total" x={size / 2} y={size / 2 + 2} textAnchor="middle">
              {tickText(total, chart.unit, total)}
            </text>
            <text x={size / 2} y={size / 2 + 20} textAnchor="middle">
              합계
            </text>
          </>
        )}
      </Stage>
      <ul className="chart-shares">
        {slices.map((slice, i) => (
          <li key={i}>
            <Key color={color(i)} />
            <span>{slice.label}</span>
            <b>{share(slice.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}
