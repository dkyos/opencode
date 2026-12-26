import { createContext, useContext } from "react"
import { marked } from "marked"

/**
 * Something shown in the side panel: a code block from a reply, or a file in the agent's workspace.
 * Workspace files carry `path` and are read from the server when opened; code blocks carry `content`.
 */
export type Artifact = {
  id: string
  title: string
  language: string
  content?: string
  path?: string
}

export type ArtifactKind = "html" | "svg" | "markdown" | "image" | "code"

const EXT_LANG: Record<string, string> = {
  html: "html",
  htm: "html",
  svg: "svg",
  md: "markdown",
  markdown: "markdown",
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  json: "json",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  rb: "ruby",
  sh: "bash",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  css: "css",
  sql: "sql",
  csv: "csv",
  txt: "text",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
}

export function languageOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? ""
  return EXT_LANG[ext] ?? (ext || "text")
}

export function kindOf(artifact: Artifact): ArtifactKind {
  const lang = artifact.language.toLowerCase()
  if (lang === "html" || lang === "htm") return "html"
  if (lang === "svg" || (lang === "xml" && artifact.content?.trimStart().startsWith("<svg"))) return "svg"
  if (lang === "markdown" || lang === "md") return "markdown"
  if (lang === "image") return "image"
  return "code"
}

/** Kinds with a rendered view next to the source. */
export function previewable(artifact: Artifact) {
  return kindOf(artifact) !== "code"
}

/** Code blocks worth opening in the panel: anything renderable, or long enough to read better there. */
export function worthOpening(language: string, code: string) {
  const lang = language.toLowerCase()
  if (["html", "htm", "svg", "markdown", "md"].includes(lang)) return true
  // Drawn in the reply itself.
  if (lang === "chart") return false
  return code.split("\n").length >= 15
}

export function basename(path: string) {
  return path.split("/").filter(Boolean).pop() ?? path
}

const MIME: Record<string, string> = {
  html: "text/html",
  svg: "image/svg+xml",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
}

export function downloadArtifact(artifact: Artifact, content: string | Uint8Array) {
  const lang = artifact.language.toLowerCase()
  const ext = Object.entries(EXT_LANG).find(([, value]) => value === lang)?.[0] ?? "txt"
  const name = artifact.path ? basename(artifact.path) : `${artifact.title.replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 50) || "artifact"}.${ext}`
  const blob = new Blob([content as BlobPart], { type: `${MIME[lang] ?? "text/plain"};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Lets deeply nested views (Markdown, tool cards) open the side panel. */
export const ArtifactContext = createContext<(artifact: Artifact) => void>(() => {})
export const useOpenArtifact = () => useContext(ArtifactContext)

/** Workspace paths from tool input may be absolute; the file API wants them relative to the session's directory. */
export function relativeTo(directory: string | undefined, path: string) {
  if (!directory || !path.startsWith("/")) return path.replace(/^\.\//, "")
  const root = directory.endsWith("/") ? directory : directory + "/"
  return path.startsWith(root) ? path.slice(root.length) : path
}

/** Panel title for a code block: an HTML <title>, else its first line without comment or heading marks. */
export function titleOf(language: string, source: string) {
  const firstLine = source.trimStart().split("\n")[0] ?? ""
  return /<title>([^<]+)<\/title>/i.exec(source)?.[1]?.trim() ?? (firstLine.replace(/^[#/<!\-\s*]+/, "").slice(0, 40) || language || "code")
}

/** One artifact as it changed over a conversation: every version, oldest first. */
export type ArtifactGroup = { key: string; title: string; language: string; versions: Artifact[] }

type CodeToken = { type: string; lang?: string; text?: string; tokens?: CodeToken[]; items?: CodeToken[] }

function codeBlocks(text: string): { language: string; source: string }[] {
  const out: { language: string; source: string }[] = []
  const walk = (tokens: CodeToken[]) => {
    for (const token of tokens) {
      if (token.type === "code" && token.text !== undefined) out.push({ language: (token.lang ?? "").split(/\s/)[0] ?? "", source: token.text })
      if (token.tokens) walk(token.tokens)
      if (token.items) walk(token.items)
    }
  }
  walk(marked.lexer(text) as unknown as CodeToken[])
  return out
}

type Part =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; state: { status: string; input?: unknown } }
  | { type: string }

/**
 * Artifacts in a conversation, in order of first appearance. Code blocks with the same title are versions of one
 * artifact (Claude-style "v2 of 3"); files the agent wrote are grouped by path, each full write being a version.
 */
export function collectArtifacts(messages: ReadonlyArray<{ type: string; id: string; content?: unknown }>): ArtifactGroup[] {
  const groups = new Map<string, ArtifactGroup>()
  // Per file: its full-text writes, and whether a partial edit came after the last one.
  const files = new Map<string, { writes: string[]; edited: boolean }>()
  const group = (key: string, title: string, language: string) => {
    const found = groups.get(key)
    if (found) return found
    const created: ArtifactGroup = { key, title, language, versions: [] }
    groups.set(key, created)
    return created
  }
  for (const message of messages) {
    if (message.type !== "assistant" || !Array.isArray(message.content)) continue
    for (const part of message.content as Part[]) {
      if (part.type === "text" && "text" in part) {
        for (const block of codeBlocks(part.text)) {
          if (!worthOpening(block.language, block.source)) continue
          const title = titleOf(block.language, block.source)
          const target = group(`code:${title.toLowerCase()}`, title, block.language || "text")
          if (target.versions.at(-1)?.content === block.source) continue
          target.versions.push({ id: `${target.key}#${target.versions.length + 1}`, title, language: target.language, content: block.source })
        }
      }
      if (part.type === "tool" && "name" in part && part.state.status === "completed") {
        if (!["write", "edit", "apply_patch", "patch"].includes(part.name)) continue
        const input = (part.state.input ?? {}) as Record<string, unknown>
        const path = input.path ?? input.filePath
        if (typeof path !== "string" || !path) continue
        group(`file:${path}`, basename(path), languageOf(path))
        const history = files.get(path) ?? { writes: [], edited: false }
        files.set(path, history)
        if (part.name === "write" && typeof input.content === "string") {
          if (history.writes.at(-1) !== input.content) history.writes.push(input.content)
          history.edited = false
        } else history.edited = true
      }
    }
  }
  // Written text is kept per version; after a partial edit (no full text) the newest version is read from disk.
  for (const [path, history] of files) {
    const target = groups.get(`file:${path}`)!
    const versions: Artifact[] = history.writes.map((content, i) => ({
      id: `${target.key}#${i + 1}`,
      title: target.title,
      language: target.language,
      path,
      content,
    }))
    if (history.edited || versions.length === 0)
      versions.push({ id: `${target.key}#live`, title: target.title, language: target.language, path })
    target.versions = versions
  }
  return [...groups.values()]
}

/** The group and version index an opened artifact belongs to. */
export function locate(groups: ArtifactGroup[], artifact: Artifact): { group: ArtifactGroup; index: number } | undefined {
  for (const group of groups) {
    const index = artifact.path
      ? group.key === `file:${artifact.path}` || group.versions.some((v) => v.path === artifact.path)
        ? group.versions.length - 1
        : -1
      : group.versions.findIndex((v) => v.content === artifact.content)
    if (index >= 0) return { group, index }
  }
  return undefined
}
