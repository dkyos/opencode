import { useMemo } from "react"
import { marked } from "marked"
import DOMPurify from "dompurify"
import { useOpenArtifact, worthOpening } from "../artifacts"

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

// Code blocks get a header with the language, copy, and (for long or renderable code) open-in-panel.
marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const language = (lang ?? "").trim().split(/\s+/)[0] ?? ""
      const open = worthOpening(language, text)
        ? `<button class="code-btn" data-act="open">열기</button>`
        : ""
      return `<div class="code-block"><div class="code-head"><span>${escape(language || "code")}</span>${open}<button class="code-btn" data-act="copy">복사</button></div><pre><code data-lang="${escape(language)}">${escape(text)}</code></pre></div>`
    },
  },
})

// Links from model output open in a new tab and never get the opener.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank")
    node.setAttribute("rel", "noopener noreferrer")
  }
})

let counter = 0

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false }) as string), [text])
  const open = useOpenArtifact()
  return (
    <div
      className="markdown"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const button = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]")
        if (!button) return
        const code = button.closest(".code-block")?.querySelector("code")
        if (!code) return
        const source = code.textContent ?? ""
        if (button.dataset.act === "copy") {
          void navigator.clipboard.writeText(source).then(() => {
            button.textContent = "복사됨"
            setTimeout(() => (button.textContent = "복사"), 1500)
          })
        }
        if (button.dataset.act === "open") {
          const language = code.dataset.lang || "text"
          const firstLine = source.split("\n").find((line) => line.trim()) ?? ""
          const title = /<title>([^<]+)<\/title>/i.exec(source)?.[1] ?? (firstLine.replace(/^[#/<!\-\s*]+/, "").slice(0, 40) || language)
          open({ id: `code:${++counter}`, title, language, content: source })
        }
      }}
    />
  )
}
