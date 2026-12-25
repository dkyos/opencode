import { useEffect, useRef, useState } from "react"
import { client, errorText } from "../api"
import { Markdown } from "./Markdown"

type Asked = { question: string; answer?: string; error?: string }

// The server offers the session's tools to this call but runs none, so a tool call would come back as an empty answer.
const INSTRUCTIONS = [
  "The user is asking a quick side question about the conversation so far.",
  "Answer directly and concisely in Markdown from what you already know, in the user's language.",
  "Do not call any tools and do not take any actions.",
].join(" ")

/** Questions beside the conversation: answered from it, and gone when the window closes. */
export function Aside({ sessionID, onClose }: { sessionID: string; onClose: () => void }) {
  const [asked, setAsked] = useState<Asked[]>([])
  const [text, setText] = useState("")
  const end = useRef<HTMLDivElement>(null)
  const waiting = asked.some((item) => !item.answer && !item.error)
  // In braces: scrollIntoView returns a promise in new browsers, which React would take for a cleanup function.
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "nearest" })
  }, [asked])

  async function ask() {
    const question = text.trim()
    if (!question || waiting) return
    setText("")
    const at = asked.length
    const settle = (result: Partial<Asked>) =>
      setAsked((list) => list.map((item, i) => (i === at ? { ...item, ...result } : item)))
    setAsked([...asked, { question }])
    const earlier = asked.flatMap((item) => (item.answer ? [`Q: ${item.question}\nA: ${item.answer}`] : []))
    try {
      const result = await client.session.generate({
        sessionID,
        prompt: [INSTRUCTIONS, ...(earlier.length ? ["Earlier side questions:", ...earlier] : []), question].join("\n\n"),
      })
      settle(result.text.trim() ? { answer: result.text.trim() } : { error: "답을 받지 못했어요. 대화창에서 물어봐 주세요." })
    } catch (err) {
      settle({ error: errorText(err) })
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="modal aside-dialog" role="dialog" aria-modal="true" aria-label="잠깐 질문">
        <header className="modal-head">
          <h2>잠깐 질문</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <p className="modal-note">
          지금까지의 대화만 보고 답하고, 닫으면 사라져요. 웹이나 파일은 확인하지 않아요.
        </p>
        <div className="aside-thread">
          {asked.map((item, i) => (
            <div key={i} className="aside-item">
              <div className="bubble">{item.question}</div>
              {item.answer ? <Markdown text={item.answer} streaming={false} /> : null}
              {item.error ? <div className="error-box">{item.error}</div> : null}
              {!item.answer && !item.error ? <span className="shimmer">생각하는 중</span> : null}
            </div>
          ))}
          <div ref={end} />
        </div>
        <form
          className="aside-form"
          onSubmit={(e) => {
            e.preventDefault()
            void ask()
          }}
        >
          <input
            value={text}
            autoFocus
            onChange={(e) => setText(e.target.value)}
            placeholder="대화에 남기지 않고 물어보기"
            aria-label="잠깐 질문"
          />
          <button className="btn primary" disabled={!text.trim() || waiting}>
            묻기
          </button>
        </form>
      </div>
    </div>
  )
}
