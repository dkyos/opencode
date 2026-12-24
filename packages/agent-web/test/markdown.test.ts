import { expect, test } from "bun:test"
import { renderMarkdown } from "../src/markdown"

test("keeps ranges written with a tilde, which decide how much medicine someone takes", () => {
  expect(renderMarkdown("1회 1~2캡슐(만 8세~15세 미만 1캡슐), 1일 1~3회")).toContain(
    "1회 1~2캡슐(만 8세~15세 미만 1캡슐), 1일 1~3회",
  )
  expect(renderMarkdown("~~취소~~ 1~2정")).toContain("<del>취소</del> 1~2정")
})

test("bolds text a Korean particle follows, and leaves other asterisks alone", () => {
  expect(renderMarkdown("**하루 1~3회(최대 6알)**까지, **`a`** *b*")).toBe(
    "<p><strong>하루 1~3회(최대 6알)</strong>까지, <strong><code>a</code></strong> <em>b</em></p>\n",
  )
  expect(renderMarkdown("2 ** 3 ** 4")).toBe("<p>2 ** 3 ** 4</p>\n")
})

test("keeps single line breaks", () => {
  expect(renderMarkdown("출처: 가\n안내")).toContain("<br>")
})
