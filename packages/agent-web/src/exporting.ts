import type { SessionMessageInfo } from "@opencode/client"
import { client } from "./api"
import { following, PAGE } from "./paging"

/** A conversation as Markdown: user turns as quotes, assistant text as written, tools as one line each. */
export function toMarkdown(title: string, messages: SessionMessageInfo[]): string {
  const lines = [`# ${title || "대화"}`, ""]
  for (const message of messages) {
    if (message.type === "user") {
      lines.push("## 사용자", "", message.text, "")
      for (const file of message.files ?? []) lines.push(`- 첨부: ${file.name ?? file.mime}`)
      if (message.files?.length) lines.push("")
    }
    if (message.type === "assistant") {
      lines.push(`## 에이전트 (${message.model.id})`, "")
      for (const part of message.content) {
        if (part.type === "text" && part.text.trim()) lines.push(part.text.trim(), "")
        if (part.type === "tool") lines.push(`> 도구: ${part.name} (${part.state.status})`, "")
      }
      if (message.error) lines.push(`> 오류: ${message.error.message}`, "")
    }
  }
  return lines.join("\n")
}

export function download(name: string, text: string, mime = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function fileName(title: string, ext: string) {
  const base = (title || "conversation").replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60)
  return `${base}.${ext}`
}

/** Downloads a session as a Markdown file. */
export async function exportSession(sessionID: string, title: string) {
  const messages: SessionMessageInfo[] = []
  for (let cursor: string | undefined; ; ) {
    const page = await client.message.list(cursor ? { sessionID, limit: PAGE, cursor } : { sessionID, limit: PAGE, order: "asc" })
    messages.push(...page.data)
    cursor = following(page)
    if (!cursor) break
  }
  download(fileName(title, "md"), toMarkdown(title, messages))
}
