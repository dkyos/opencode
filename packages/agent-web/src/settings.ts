// Display preferences, kept in this browser. Applied as data attributes on <html>, which styles.css reads.
export type ReplyFont = "serif" | "sans" | "system"
export type TextSize = "sm" | "md" | "lg"
export type Theme = "system" | "light" | "dark"
export type Settings = { font: ReplyFont; size: TextSize; theme: Theme }

const KEY = "agent.settings"
const DEFAULTS: Settings = { font: "serif", size: "md", theme: "system" }

export const FONTS: { value: ReplyFont; name: string; note: string; family: string }[] = [
  { value: "serif", name: "Source Serif 4", note: "세리프 · 한글은 Pretendard", family: '"Source Serif 4 Variable", "Pretendard Variable", serif' },
  { value: "sans", name: "Pretendard", note: "산세리프 · 영문은 Inter 기반", family: '"Pretendard Variable", sans-serif' },
  { value: "system", name: "시스템 글꼴", note: "기기 기본 글꼴 (SF Pro, Apple SD Gothic Neo 등)", family: "system-ui, sans-serif" },
]

export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Settings> | null
    if (saved) return { ...DEFAULTS, ...saved }
    // The first version stored only a font style under another key.
    if (localStorage.getItem("agent.font") === "chatgpt") return { ...DEFAULTS, font: "sans" }
  } catch {
    // Unreadable storage: defaults.
  }
  return DEFAULTS
}

export function applySettings(settings: Settings) {
  const root = document.documentElement
  root.dataset.font = settings.font
  root.dataset.size = settings.size
  if (settings.theme === "system") delete root.dataset.theme
  else root.dataset.theme = settings.theme
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this page only.
  }
}
