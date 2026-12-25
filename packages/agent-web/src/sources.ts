import type { SessionMessageAssistant } from "@opencode/client"

export type Source = { url: string; title: string; site: string }

/** Web pages the agent found or opened for a reply, those the reply names first. Not a claim that each was used. */
export function sourcesOf(messages: SessionMessageAssistant[], text = ""): Source[] {
  const found = new Map<string, Source>()
  const add = (url: string, title?: string) => {
    const parsed = URL.canParse(url) ? new URL(url) : undefined
    // Links come from web pages: nothing but web addresses may become one here.
    if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return
    const key = parsed.href.replace(/#.*$/, "").replace(/\/$/, "")
    const known = found.get(key)
    const site = parsed.hostname.replace(/^www\./, "")
    if (!known) found.set(key, { url: parsed.href, title: title?.trim() || site, site })
    else if (title?.trim() && known.title === known.site) known.title = title.trim()
  }
  for (const message of messages)
    for (const part of message.content) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const output = part.state.content.map((item) => (item.type === "text" ? item.text : "")).join("\n")
      if (part.name === "webfetch") add(String(part.state.input.url ?? ""))
      // The tool's own headings: "## [title](url)", with an optional "Published:" line after.
      if (part.name === "websearch")
        for (const match of output.matchAll(/^## \[(.*)\]\((https?:\/\/\S+)\)$/gm)) add(match[2]!, match[1])
      // Scripts (Code Mode) call the same tools; the calls are recorded, their results only as far as the script kept them.
      const calls = part.state.metadata?.toolCalls
      if (part.name !== "execute" || !Array.isArray(calls)) continue
      const inner = calls.map((call) => Object(call) as { tool?: unknown; input?: { url?: unknown } })
      inner.filter((call) => call.tool === "webfetch").forEach((call) => add(String(call.input?.url ?? "")))
      if (inner.some((call) => call.tool === "websearch"))
        for (const match of output.matchAll(/"url":\s*"(https?:[^"\\]+)"(?:,\s*"title":\s*"((?:[^"\\]|\\.)*)")?/g))
          add(match[1]!, match[2]?.replace(/\\(.)/g, "$1"))
    }
  const named = (source: Source) => (text.includes(source.url.replace(/\/$/, "")) ? 0 : 1)
  return [...found.values()].sort((a, b) => named(a) - named(b))
}
