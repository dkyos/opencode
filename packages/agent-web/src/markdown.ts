import { marked, type Token, type Tokens } from "marked"
import { worthOpening } from "./artifacts"
import { codeHtml, diagramOf, escapeHtml, mathHtml } from "./rich"

const math = (source: string, display: boolean, raw: string) => {
  const html = mathHtml(source, display)
  if (!html) return escapeHtml(raw)
  return `<span class="math${display ? " block" : ""}" role="math" aria-label="${escapeHtml(source)}">${html}</span>`
}
// Hangul belongs to a formula only inside \\text{}: "$5인데 $10" is about money.
const formula = (source: string) => !/[가-힣]/.test(source.replace(/\\(?:text|mathrm|textbf)\{[^}]*\}/g, ""))

marked.use({
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src) => src.match(/(?:^|\n) {0,3}(?:\$\$|\\\[)/)?.index,
      tokenizer(src) {
        const match = src.match(/^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/)
        if (!match) return
        return { type: "mathBlock", raw: match[0], text: (match[1] ?? match[2]!).trim() }
      },
      renderer: (token) => `<p>${math(token.text, true, token.raw)}</p>`,
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src) => src.match(/\$|\\[([]/)?.index,
      tokenizer(src) {
        // As Pandoc: no space inside the dollars and no digit after them, so "$5 and $10" and "$100~$200" stay money. No letter
        // after them and no backtick inside either: "$HOME/bin:$PATH" and code are not formulas.
        const match =
          src.match(/^\$\$([^$]+?)\$\$/) ??
          src.match(/^\\\[([\s\S]+?)\\\]/) ??
          src.match(/^\\\(([\s\S]+?)\\\)/) ??
          src.match(/^\$(?!\s)((?:\\.|[^$\\\n`])+?)(?<!\s)\$(?![\dA-Za-z_{])/)
        if (!match || !formula(match[1]!)) return
        return { type: "mathInline", raw: match[0], text: match[1]!.trim(), display: /^(?:\$\$|\\\[)/.test(match[0]) }
      },
      renderer: (token) => math(token.text, token.display, token.raw),
    },
  ],
})

// Code blocks get a header with the language, copy, and (for long or renderable code) open-in-panel.
marked.use({
  gfm: true,
  // Models put a line break where they want one, as chat apps show it.
  breaks: true,
  tokenizer: {
    // CommonMark leaves **6알)**까지 unbolded: a closing ** after punctuation must not touch a letter, and Korean
    // particles always do. Everything but ** goes on to the default rule.
    emStrong(src) {
      const match = src.match(/^\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?!\*)/)
      if (!match) return false
      return { type: "strong", raw: match[0], text: match[1]!, tokens: this.lexer.inlineTokens(match[1]!) }
    },
    // Only ~~text~~ is struck out. GFM also takes single tildes, which turns "1~2캡슐(8세~15세" into 12캡슐.
    del(src) {
      const match = src.match(/^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?!~)/)
      if (!match) return undefined
      return { type: "del", raw: match[0], text: match[1]!, tokens: this.lexer.inlineTokens(match[1]!) }
    },
  },
  renderer: {
    code({ text, lang, raw }) {
      const language = languageOf(lang)
      const drawn = language === "mermaid" ? diagramOf(text) : undefined
      const image = drawn
        ? `<div class="diagram"><img alt="다이어그램" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn)}"></div>`
        : ""
      const open = drawn || worthOpening(language, text) ? `<button class="code-btn" data-act="open">열기</button>` : ""
      return `<div class="code-block"><div class="code-head"><span>${escapeHtml(language || "code")}</span>${open}<button class="code-btn" data-act="copy">복사</button></div>${image}<pre${drawn ? " hidden" : ""}><code data-lang="${escapeHtml(language)}">${codeHtml(text, language, isOpen(raw)) ?? escapeHtml(text)}</code></pre></div>`
    },
  },
})

const languageOf = (lang?: string) => (lang ?? "").trim().split(/\s+/)[0]!
/** A fence without its end: the rest is still being written. */
const isOpen = (raw: string) => /^ {0,3}(?:```|~~~)/.test(raw) && !/\n {0,3}(?:`{3,}|~{3,})\s*$/.test(raw)

export type MarkdownBlock = { kind: "html"; html: string } | { kind: "chart"; source: string; open: boolean }

/**
 * A reply in pieces, so that a new word touches only the last one: what is above keeps its selection, its scroll
 * position and its buttons. The HTML still has to be sanitized.
 */
export function renderBlocks(text: string, streaming = false): MarkdownBlock[] {
  const tokens = marked.lexer(streaming ? settle(text) : text)
  const chart = (token: Token) => token.type === "code" && languageOf(token.lang).toLowerCase() === "chart"
  // Raw HTML can open in one token and close in another (<details>), so there everything between charts stays together.
  const whole = tokens.some((token) => token.type === "html")
  const pieces = tokens.reduce<Token[][]>((all, token) => {
    if (token.type === "space" || token.type === "def") return all
    const last = all.at(-1)
    if (!whole || !last || chart(token) || chart(last[0]!)) return [...all, [token]]
    last.push(token)
    return all
  }, [])
  return pieces.map((piece) => {
    const first = piece[0]!
    if (chart(first)) return { kind: "chart", source: (first as Tokens.Code).text, open: streaming && isOpen(first.raw) }
    return { kind: "html", html: marked.parser(piece) }
  })
}

/** Hides what is half written at the end of a growing reply: marks without their partner, links without their address. */
export function settle(text: string) {
  if ((text.match(/^ {0,3}(?:```|~~~)/gm) ?? []).length % 2) return text
  // A table row appears once it is whole, and a table once its second line says it is one.
  const rows = text.replace(/(^|\n)\|[^\n]*(?:\n[|:\- ]*)?$/, "$1")
  const start = rows.lastIndexOf("\n") + 1
  const line = rows.slice(start).replace(/!?\[([^\]]*)\]\([^)]*$/, "$1")
  const closed = close(line, "`")
  const marks = closed.replace(/`[^`]*`/g, "").match(/\*\*/g) ?? []
  return rows.slice(0, start) + (marks.length % 2 ? close(closed.replace(/([^*])\*$/, "$1"), "**") : closed)
}

function close(line: string, mark: string) {
  if (line.split(mark).length % 2) return line
  return line.endsWith(mark) ? line.slice(0, -mark.length) : line.trimEnd() + mark
}

/** HTML that still has to be sanitized. */
export const renderMarkdown = (text: string) => marked.parse(text, { async: false })
