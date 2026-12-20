import { createContext, useContext } from "react"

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
