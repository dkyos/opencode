import { useEffect, useState } from "react"
import { errorText } from "../api"
import { disablePush, enablePush, pushOn, pushSupported, testPush } from "../push"

export function NotificationSettings() {
  const [on, setOn] = useState<boolean>()
  const [pending, setPending] = useState(false)
  const [note, setNote] = useState<string>()
  const supported = pushSupported()

  useEffect(() => {
    if (supported) void pushOn().then(setOn, () => setOn(false))
  }, [supported])

  async function run(action: () => Promise<unknown>, done?: string) {
    setPending(true)
    setNote(undefined)
    try {
      await action()
      setOn(await pushOn())
      setNote(done)
    } catch (err) {
      setNote(errorText(err))
    }
    setPending(false)
  }

  return (
    <>
      <h3>완료 알림</h3>
      <p className="modal-note">
        다른 화면을 보는 동안 답변이 끝나거나 확인이 필요하면 이 기기로 알려줘요. 잠금화면에 보일 수 있어서 대화 내용은
        넣지 않아요.
      </p>
      {!supported ? (
        <p className="modal-note">
          이 브라우저에서는 알림을 쓸 수 없어요. iPhone은 공유 메뉴에서 홈 화면에 추가한 뒤, 그 아이콘으로 열어 켜 주세요.
        </p>
      ) : (
        <div className="notify">
          <button
            className={`btn ${on ? "ghost" : "primary"}`}
            disabled={pending || on === undefined}
            onClick={() => void run(on ? disablePush : enablePush)}
          >
            {on ? "알림 끄기" : "알림 켜기"}
          </button>
          {on ? (
            <button className="btn ghost" disabled={pending} onClick={() => void run(testPush, "시험 알림을 보냈어요.")}>
              시험 알림 보내기
            </button>
          ) : null}
        </div>
      )}
      {note ? (
        <p className="modal-note" role="status">
          {note}
        </p>
      ) : null}
    </>
  )
}
