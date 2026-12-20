import { useState } from "react"
import type { PermissionRequest } from "@opencode/client"
import { client, errorText } from "../api"

const ACTIONS: Record<string, string> = {
  bash: "명령을 실행하려고 합니다",
  edit: "파일을 수정하려고 합니다",
  write: "파일을 쓰려고 합니다",
  read: "파일을 읽으려고 합니다",
  webfetch: "웹 페이지를 읽으려고 합니다",
  external_directory: "작업 폴더 밖에 접근하려고 합니다",
}

export function PermissionPrompt({ request }: { request: PermissionRequest }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  async function reply(decision: "once" | "always" | "reject") {
    setPending(true)
    try {
      await client.permission.reply({ sessionID: request.sessionID, requestID: request.id, decision })
    } catch (err) {
      setError(errorText(err))
      setPending(false)
    }
  }

  return (
    <div className="permission">
      <div className="permission-title">{request.message ?? ACTIONS[request.action] ?? `${request.action} 권한이 필요합니다`}</div>
      {request.resources.length ? (
        <pre className="permission-resources">{request.resources.join("\n")}</pre>
      ) : null}
      {error ? <div className="error-box">{error}</div> : null}
      <div className="permission-actions">
        <button className="btn ghost" disabled={pending} onClick={() => void reply("reject")}>
          거절
        </button>
        <button className="btn ghost" disabled={pending} onClick={() => void reply("always")}>
          항상 허용
        </button>
        <button className="btn primary" disabled={pending} onClick={() => void reply("once")}>
          이번만 허용
        </button>
      </div>
    </div>
  )
}
