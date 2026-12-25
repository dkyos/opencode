import { useSyncExternalStore } from "react"

// Math and diagrams. Both libraries are large, so each loads the first time a reply needs it; until then the source
// shows as written, and `useRich` re-renders the reply when the drawn version is ready.
type Katex = typeof import("katex").default
let katex: Katex | undefined
let loadingKatex: Promise<void> | undefined
const diagrams = new Map<string, string | null>()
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
