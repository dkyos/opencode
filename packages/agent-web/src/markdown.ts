import { marked } from "marked"
import { worthOpening } from "./artifacts"
import { diagramOf, mathHtml } from "./rich"

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

const math = (source: string, display: boolean, raw: string) => {
  const html = mathHtml(source, display)
  if (!html) return escape(raw)
  return `<span class="math${display ? " block" : ""}" role="math" aria-label="${escape(source)}">${html}</span>`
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
    code({ text, lang }) {
      const language = (lang ?? "").trim().split(/\s+/)[0] ?? ""
      const drawn = language === "mermaid" ? diagramOf(text) : undefined
      const image = drawn
        ? `<div class="diagram"><img alt="다이어그램" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn)}"></div>`
        : ""
      const open = drawn || worthOpening(language, text) ? `<button class="code-btn" data-act="open">열기</button>` : ""
      return `<div class="code-block"><div class="code-head"><span>${escape(language || "code")}</span>${open}<button class="code-btn" data-act="copy">복사</button></div>${image}<pre${drawn ? " hidden" : ""}><code data-lang="${escape(language)}">${escape(text)}</code></pre></div>`
    },
  },
})

/** HTML that still has to be sanitized. */
export const renderMarkdown = (text: string) => marked.parse(text, { async: false })
