import { useMemo } from "react"
import DOMPurify from "dompurify"
import { titleOf, useOpenArtifact } from "../artifacts"
import { renderMarkdown } from "../markdown"

// Links from model output open in a new tab and never get the opener.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank")
    node.setAttribute("rel", "noopener noreferrer")
  }
})

let counter = 0

export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const html = useMemo(() => DOMPurify.sanitize(renderMarkdown(text)), [text])
  const open = useOpenArtifact()
  return (
    <div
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
          const title = titleOf(language, source)
          open({ id: `code:${++counter}`, title, language, content: source })
        }
      }}
    />
  )
}
