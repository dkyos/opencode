import { useEffect, useState, type RefObject } from "react"

/** Appears below text marked in a reply. Below, because phones put their own menu above the selection. */
export function QuoteButton({ within, onQuote }: { within: RefObject<HTMLElement | null>; onQuote: (text: string) => void }) {
  const [at, setAt] = useState<{ x: number; y: number; text: string }>()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setAt(marked(within.current)), 180)
    }
    const hide = () => {
      setAt(undefined)
      update()
    }
    document.addEventListener("selectionchange", update)
    window.addEventListener("resize", hide)
    document.addEventListener("scroll", hide, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("selectionchange", update)
      window.removeEventListener("resize", hide)
      document.removeEventListener("scroll", hide, true)
    }
  }, [within])

  if (!at) return null
  return (
    <button
      className="quote-button"
      style={{ left: at.x, top: at.y }}
      // Pressing must not drop the selection before the click arrives.
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        onQuote(at.text)
        window.getSelection()?.removeAllRanges()
        setAt(undefined)
      }}
    >
      이 부분 질문하기
    </button>
  )
}

function marked(pane: HTMLElement | null) {
  const selection = window.getSelection()
  if (!pane || !selection || selection.isCollapsed || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const reply = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".row.assistant")
  // Within one reply; the end may sit just past it when a whole paragraph is marked.
  if (!pane.contains(range.startContainer) || !reply(range.startContainer)) return
  if (!pane.contains(range.endContainer)) return
  const text = selection.toString().trim()
  const box = range.getBoundingClientRect()
  const area = pane.getBoundingClientRect()
  if (!text || box.bottom < area.top || box.top > area.bottom) return
  return {
    x: Math.min(window.innerWidth - 80, Math.max(80, box.left + box.width / 2)),
    y: Math.min(area.bottom - 44, box.bottom + 10),
    text,
  }
}
