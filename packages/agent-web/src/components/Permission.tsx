import { useState } from "react"
import type { PermissionRequest } from "@opencode/client"
import { client, errorText } from "../api"

const ACTIONS: Record<string, string> = {
  bash: "명령을 실행하려고 합니다",
  edit: "파일을 수정하려고 합니다",
  write: "파일을 쓰려고 합니다",
  read: "파일을 읽으려고 합니다",
  webfetch: "웹 페이지를 읽으려고 합니다",
  openwiki_add_comment: "OpenWiki 페이지에 댓글을 달려고 합니다",
  openwiki_add_database_row: "OpenWiki 데이터베이스에 행을 추가하려고 합니다",
  openwiki_add_html: "OpenWiki 페이지에 HTML을 붙이려고 합니다",
  openwiki_create_page: "OpenWiki 페이지를 만들려고 합니다",
  openwiki_upload_file: "OpenWiki 페이지에 파일을 올리려고 합니다",
  openwiki_update_page: "OpenWiki 페이지를 수정하려고 합니다",
  openwiki_trash_page: "OpenWiki 페이지를 휴지통으로 옮기려고 합니다",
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

  // A connector's tool asks for "*", which tells nothing: show what it is called with instead.
  const resources = request.resources.filter((resource) => resource !== "*")
  const input = Object.entries(Object(request.metadata?.input) as Record<string, unknown>).map(
    ([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  )
  const details = (resources.length ? resources : input).join("\n")

  return (
    <div className="permission">
      <div className="permission-title">{request.message ?? ACTIONS[request.action] ?? `${request.action} 권한이 필요합니다`}</div>
      {details ? (
        <pre className="permission-resources">{details.length > 2000 ? `${details.slice(0, 2000)}…` : details}</pre>
      ) : null}
      {error ? <div className="error-box">{error}</div> : null}
      <div className="permission-actions">
        <button className="btn ghost" disabled={pending} onClick={() => void reply("reject")}>
          거절
        </button>
        {/* The server asks for these every time, so "always" would promise what it does not do. */}
        {request.metadata?.required === true ? null : (
          <button className="btn ghost" disabled={pending} onClick={() => void reply("always")}>
            항상 허용
          </button>
        )}
        <button className="btn primary" disabled={pending} onClick={() => void reply("once")}>
          이번만 허용
        </button>
      </div>
    </div>
  )
}
