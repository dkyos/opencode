import { useEffect, useMemo, useRef } from "react"
import DOMPurify from "dompurify"
import { titleOf, useOpenArtifact } from "../artifacts"
import { renderMarkdown } from "../markdown"
import { diagramOf, drawDiagram, useRich } from "../rich"

// Links from model output open in a new tab and never get the opener.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank")
    node.setAttribute("rel", "noopener noreferrer")
  }
})

let counter = 0

export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const rich = useRich()
  const html = useMemo(() => DOMPurify.sanitize(renderMarkdown(text)), [text, rich])
  const root = useRef<HTMLDivElement>(null)
  // A diagram is drawn once its source is complete.
  useEffect(() => {
    if (streaming) return
    root.current
      ?.querySelectorAll('code[data-lang="mermaid"]')
      .forEach((code) => void drawDiagram(code.textContent ?? ""))
  }, [text, streaming, rich])
  const open = useOpenArtifact()
  return (
    <div
      ref={root}
      className={`markdown${streaming ? " streaming" : ""}`}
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
          const drawn = language === "mermaid" ? diagramOf(source) : undefined
          if (drawn) return open({ id: `code:${++counter}`, title: "다이어그램", language: "svg", content: drawn })
          const title = titleOf(language, source)
          open({ id: `code:${++counter}`, title, language, content: source })
        }
      }}
    />
  )
}
