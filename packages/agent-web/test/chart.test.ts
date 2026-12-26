import { expect, test } from "bun:test"
import { amount, parseChart, rangeOf, slicesOf, spansOf, tableOf, ticksOf, tickText } from "../src/chart"
import { renderBlocks, settle } from "../src/markdown"
import { plainText } from "../src/share"

const parse = (spec: unknown) => parseChart(JSON.stringify(spec))

test("reads our shape and Chart.js'", () => {
  const ours = parse({ type: "bar", labels: ["1월", "2월"], series: [{ name: "매출", data: ["1,200", null] }] })
  expect(ours).toMatchObject({ type: "bar", labels: ["1월", "2월"], series: [{ name: "매출", values: [1200, null] }] })
  expect(parse({ type: "bar", data: { labels: ["1월", "2월"], datasets: [{ label: "매출", data: [1200, null] }] } })).toEqual(ours)
})

test("what is no chart stays code, and no number gets lost", () => {
  expect(parseChart('{"type":"bar","labels":["a"')).toBeUndefined()
  expect(parse({ type: "bar", labels: ["a"], series: [{ name: "x", data: ["없음"] }] })).toBeUndefined()
  expect(parse({ type: "line", labels: ["a"], series: [{ name: "x", data: [1, 2] }] })).toMatchObject({ labels: ["a", "2"] })
  expect(parse({ type: "pie", labels: ["a", "b"], series: [{ name: "x", data: [3, -1] }] })).toMatchObject({ type: "bar" })
})

test("axes have round ticks; bars start at zero, lines only when it helps", () => {
  expect(ticksOf(0, 171)).toEqual([0, 50, 100, 150, 200])
  expect(ticksOf(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3])
  expect(ticksOf(-12, 30)).toEqual([-20, -10, 0, 10, 20, 30])
  expect(rangeOf([1300, 1350], false)).toEqual([1300, 1350])
  expect(rangeOf([1300, 1350], true)).toEqual([0, 1350])
  expect(tickText(20000, "원", 20000)).toBe("2만")
  expect(tickText(20000, "만원", 20000)).toBe("20,000")
  expect([amount(-1.5, "$"), amount(12, "%"), amount(null)]).toEqual(["-$1.5", "12%", "–"])
})

test("stacks go up and down apart; many slices end in one for the rest", () => {
  const series = [2, -1, 3].map((value, i) => ({ name: String(i), values: [value] }))
  expect(spansOf(series, true)).toEqual([[[0, 2]], [[0, -1]], [[2, 5]]])
  const slices = slicesOf([..."abcdefghij"], [10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  expect(slices).toHaveLength(8)
  expect(slices.at(-1)).toEqual({ label: "나머지 3개", value: 6 })
})

test("a chart is its own block, waiting while it is written", () => {
  const text = '앞\n\n```chart\n{"type":"bar"}\n```\n\n뒤'
  expect(renderBlocks(text).map((block) => block.kind)).toEqual(["html", "chart", "html"])
  expect(renderBlocks(text, true)[1]).toEqual({ kind: "chart", source: '{"type":"bar"}', open: false })
  expect(renderBlocks('```chart\n{"type":', true)).toEqual([{ kind: "chart", source: '{"type":', open: true }])
  expect(renderBlocks("<details>\n\n본문\n\n</details>")).toHaveLength(1)
})

test("a growing reply hides half-written marks", () => {
  expect(settle("앞 **굵")).toBe("앞 **굵**")
  expect(settle("앞 **굵은*")).toBe("앞 **굵은**")
  expect(settle("앞 **")).toBe("앞 ")
  expect(settle("앞 `cod")).toBe("앞 `cod`")
  expect(settle("[문서](https://exa")).toBe("문서")
  expect(settle("표\n\n| 가 | 나 |\n|--")).toBe("표\n\n")
  expect(settle("| 가 |\n|---|\n| 1 |\n| 2")).toBe("| 가 |\n|---|\n| 1 |\n")
  expect(settle("```sh\necho **")).toBe("```sh\necho **")
  expect(settle("**다** 됨 `a**b`")).toBe("**다** 됨 `a**b`")
})

test("shares a chart as its numbers", () => {
  const spec = { type: "bar", title: "매출", unit: "만원", labels: ["1월"], series: [{ name: "2025", data: [120] }] }
  expect(plainText("```chart\n" + JSON.stringify(spec) + "\n```")).toBe("매출\n• 1월: 120만원")
  expect(tableOf(parse(spec)!)).toEqual([["", "2025"], ["1월", "120만원"]])
})
