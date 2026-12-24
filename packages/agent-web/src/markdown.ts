import { marked } from "marked"
import { worthOpening } from "./artifacts"

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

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
      const open = worthOpening(language, text) ? `<button class="code-btn" data-act="open">열기</button>` : ""
      return `<div class="code-block"><div class="code-head"><span>${escape(language || "code")}</span>${open}<button class="code-btn" data-act="copy">복사</button></div><pre><code data-lang="${escape(language)}">${escape(text)}</code></pre></div>`
    },
  },
})

/** HTML that still has to be sanitized. */
export const renderMarkdown = (text: string) => marked.parse(text, { async: false })
