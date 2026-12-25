import { expect, test } from "bun:test"
import { marked } from "marked"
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

test("takes formulas out of Markdown's hands, and leaves money alone", () => {
  // Without a browser the source stays as written: underscores and backslashes must survive.
  expect(renderMarkdown("값은 $a_1 * b_2 * c$ 이고 \\(x_1\\)")).toBe("<p>값은 $a_1 * b_2 * c$ 이고 \\(x_1\\)</p>\n")
  expect(renderMarkdown("$$\nx_1 \\\\ x_2\n$$")).toContain("x_1 \\\\ x_2")
  expect(renderMarkdown("**$5**와 *$10*")).toBe("<p><strong>$5</strong>와 <em>$10</em></p>\n")
  expect(renderMarkdown("$5인 *상품*과 $10 상품, $100~$200")).toContain("<em>상품</em>")
})

test("shell variables and code between dollar signs are not formulas", () => {
  const kinds = (text: string) => {
    const found: string[] = []
    marked.walkTokens(marked.lexer(text), (token) => void found.push(token.type))
    return found
  }
  expect(kinds("Use $HOME/bin:$PATH here")).not.toContain("mathInline")
  expect(kinds("It costs $5 and `$HOME` is set")).toContain("codespan")
  expect(kinds("It costs $5 and `$HOME` is set")).not.toContain("mathInline")
  expect(kinds("넓이는 $\\pi r^2$입니다")).toContain("mathInline")
})
