import { useSyncExternalStore } from "react"

// Math, diagrams and code colors. The libraries are large, so each loads the first time a reply needs it; until then the source
// shows as written, and `useRich` re-renders the reply when the drawn version is ready.
type Katex = typeof import("katex").default
let katex: Katex | undefined
let loadingKatex: Promise<void> | undefined
const diagrams = new Map<string, string | null>()
type Highlighter = Awaited<ReturnType<typeof import("shiki/core").createHighlighterCore>>
let highlighter: Highlighter | undefined
let loadingHighlighter: Promise<typeof import("shiki/langs")["bundledLanguages"] | undefined> | undefined
/** Languages asked for: true once their grammar is there. One that does not exist or load stays false. */
const languages = new Map<string, boolean>()
const colored = new Map<string, string>()
let version = 0
const listeners = new Set<() => void>()

function changed() {
  version++
  listeners.forEach((listener) => listener())
}

// Diagrams are drawn for the theme on screen, so a change of theme needs them again.
if (typeof document !== "undefined") {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", changed)
  new MutationObserver(changed).observe(document.documentElement, { attributeFilter: ["data-theme"] })
  window.addEventListener("online", changed)
}

export const useRich = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => version,
  )

export function mathHtml(source: string, displayMode: boolean) {
  if (katex) return katex.renderToString(source, { displayMode, throwOnError: false, output: "html" })
  if (typeof document === "undefined") return
  loadingKatex ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([module]) => {
      katex = module.default
      changed()
    },
    () => (loadingKatex = undefined),
  )
}

const dark = () => {
  const theme = document.documentElement.dataset.theme
  return theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches
}
const keyOf = (source: string) => `${dark() ? "dark" : "light"}\n${source.trim()}`

/** The drawn SVG, or nothing while it is not ready or the source has an error. */
export const diagramOf = (source: string) =>
  (typeof document === "undefined" ? undefined : diagrams.get(keyOf(source))) ?? undefined

export async function drawDiagram(source: string) {
  const key = keyOf(source)
  if (diagrams.has(key)) return
  diagrams.set(key, null)
  // Only a source with an error is given up on; a failed download is tried again when the diagram next shows.
  const mermaid = await import("mermaid").then(
    (module) => module.default,
    () => void diagrams.delete(key),
  )
  if (!mermaid) return
  try {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: key.startsWith("dark") ? "dark" : "default" })
    const drawn = await mermaid.render(`diagram-${diagrams.size}`, source.trim())
    // Shown as an image, which takes its size from width and height; mermaid writes width="100%".
    const size = `<svg width="${drawn.width}" height="${drawn.height}"`
    diagrams.set(key, drawn.svg.replace(/^<svg[^>]*>/, (tag) => tag.replace(/\s(?:width|height)="[^"]*"/g, "").replace("<svg", size)))
    changed()
  } catch {
    // Not valid mermaid: the code block stays as it is.
  }
}

/** Longer sources stay plain: coloring them would hold up the page. */
const MAX_COLORED = 30_000

/** Code as escaped HTML with a span per color, or nothing while the grammar loads. `open`: more of it is still coming. */
export function codeHtml(source: string, name: string, open = false) {
  const language = name.toLowerCase()
  if (typeof document === "undefined" || !language || source.length > MAX_COLORED) return
  if (!languages.has(language)) {
    languages.set(language, false)
    void loadLanguage(language)
  }
  if (!highlighter || !languages.get(language)) return
  const key = `${language}\n${source}`
  const known = colored.get(key)
  if (known !== undefined) return known
  const { tokens } = highlighter.codeToTokens(source, {
    lang: language,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
  })
  const html = tokens
    .map((line) =>
      line
        .map((token) => {
          const style = Object.entries(token.htmlStyle ?? {}).map(([property, value]) => `${property}:${value}`)
          return `<span style="${escapeHtml(style.join(";"))}">${escapeHtml(token.content)}</span>`
        })
        .join(""),
    )
    .join("\n")
  // A block that still grows is a new source with every piece.
  if (open) return html
  if (colored.size >= 300) colored.clear()
  colored.set(key, html)
  return html
}

async function loadLanguage(language: string) {
  loadingHighlighter ??= Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/langs"),
    import("shiki/dist/themes/github-light.mjs"),
    import("shiki/dist/themes/github-dark.mjs"),
  ]).then(
    async ([core, engine, langs, light, dark]) => {
      highlighter = await core.createHighlighterCore({
        themes: [light.default, dark.default],
        langs: [],
        engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
      })
      return langs.bundledLanguages
    },
    () => (loadingHighlighter = undefined),
  )
  const bundled = await loadingHighlighter
  // The download failed: the next code block tries again.
  if (!bundled) return void languages.delete(language)
  if (!Object.hasOwn(bundled, language)) return
  await highlighter!.loadLanguage(bundled[language as keyof typeof bundled]).then(
    () => {
      languages.set(language, true)
      changed()
    },
    () => void languages.delete(language),
  )
}

export const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
