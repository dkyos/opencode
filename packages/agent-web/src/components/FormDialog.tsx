import { useState, type ReactNode } from "react"
import { errorText } from "../api"

/** A form over the page. It asks before it throws away what was changed, and stays open when saving fails. */
export function FormDialog({ title, changed, valid, onSave, onDelete, onClose, actions, children }: {
  title: string
  changed: boolean
  valid: boolean
  onSave: () => Promise<void>
  onDelete?: () => void
  onClose: () => void
  /** The buttons that save, when there is more than the one. */
  actions?: (save: (how: () => Promise<void>) => void, disabled: boolean) => ReactNode
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => {
    if (!changed || confirm("저장하지 않은 내용이 사라져요. 닫을까요?")) onClose()
  }
  async function save(how: () => Promise<void>) {
    if (!valid || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await how()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={(e) => e.key === "Escape" && !e.nativeEvent.isComposing && close()}
    >
      <form
        className="modal connector-form"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault()
          void save(onSave)
        }}
      >
        <header className="modal-head">
          <h2>{title}</h2>
        </header>
        {children}
        {error ? <div className="error-box">{error}</div> : null}
        <div className="modal-actions">
          {onDelete ? (
            <button type="button" className="btn ghost danger" onClick={onDelete}>
              삭제
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={close}>
            취소
          </button>
          {actions ? (
            actions((how) => void save(how), !valid || busy)
          ) : (
            <button className="btn primary" disabled={!valid || busy}>
              저장
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
