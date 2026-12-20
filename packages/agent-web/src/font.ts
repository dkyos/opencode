// Reading font style: "claude" sets replies and headings in serif, "chatgpt" uses sans everywhere.
export type FontStyle = "claude" | "chatgpt"

const KEY = "agent.font"

export function savedFont(): FontStyle {
  try {
    return localStorage.getItem(KEY) === "chatgpt" ? "chatgpt" : "claude"
  } catch {
    return "claude"
  }
}

export function applyFont(style: FontStyle) {
  document.documentElement.dataset.font = style
  try {
    localStorage.setItem(KEY, style)
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this page only.
  }
}
