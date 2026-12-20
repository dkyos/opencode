import { useCallback, useEffect, useState } from "react"
import type { McpServer } from "@opencode/client"
import { client, errorText, onEvent } from "../api"

const STATUS: Record<McpServer["status"]["status"], string> = {
  connected: "연결됨",
  pending: "연결 중",
  disabled: "꺼짐",
  failed: "실패",
  needs_auth: "인증 필요",
}

/** Remote MCP servers the agent can use as tools. Local (command) servers are left to the config file. */
export function Connectors({ onClose }: { onClose: () => void }) {
  const [servers, setServers] = useState<McpServer[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [name, setName] = useState("")
  const [url, setUrl] = useState("")
  const [token, setToken] = useState("")

  const load = useCallback(async () => {
    try {
      setServers((await client.mcp.list()).data)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])

  useEffect(() => {
    void load()
    return onEvent((event) => {
      if (event.type.startsWith("mcp.")) void load()
    })
  }, [load])

  async function run(key: string, action: () => Promise<unknown>) {
    setBusy(key)
    setError(undefined)
    try {
      await action()
      await load()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(undefined)
    }
  }

  const validName = /^[a-z0-9][a-z0-9_-]{0,40}$/i.test(name)
  const validUrl = /^https:\/\/\S+$/.test(url)

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="커넥터">
        <header className="modal-head">
          <h2>커넥터</h2>
          <button className="icon-btn" onClick={onClose} aria-label="닫기" title="닫기">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <p className="modal-note">
          원격 MCP 서버를 연결하면 에이전트가 그 서버의 도구를 쓸 수 있습니다. 웹 검색은 기본으로 들어 있습니다.
        </p>
        {error ? <div className="error-box">{error}</div> : null}
        <ul className="connector-list">
          {servers?.length === 0 ? <li className="files-empty">연결된 커넥터가 없습니다</li> : null}
          {servers?.map((server) => (
            <li key={server.name}>
              <span className={`dot ${server.status.status === "connected" ? "completed" : server.status.status === "failed" ? "error" : ""}`} />
              <span className="connector-name">
                {server.title ?? server.name}
                <small>
                  {STATUS[server.status.status]}
                  {"error" in server.status ? ` · ${server.status.error}` : ""}
                </small>
              </span>
              {server.status.status === "connected" ? (
                <button
                  className="btn ghost"
                  disabled={busy !== undefined}
                  onClick={() => void run(server.name, () => client.experimental.mcp.disconnect({ server: server.name }))}
                >
                  끊기
                </button>
              ) : (
                <button
                  className="btn ghost"
                  disabled={busy !== undefined}
                  onClick={() => void run(server.name, () => client.experimental.mcp.connect({ server: server.name }))}
                >
                  연결
                </button>
              )}
              <button
                className="btn ghost danger"
                disabled={busy !== undefined}
                onClick={() => {
                  if (confirm(`${server.name} 커넥터를 삭제할까요?`))
                    void run(server.name, () => client.experimental.mcp.remove({ server: server.name }))
                }}
              >
                삭제
              </button>
            </li>
          ))}
        </ul>
        <form
          className="connector-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!validName || !validUrl) return
            void run("add", async () => {
              await client.experimental.mcp.add({
                server: name,
                config: {
                  type: "remote",
                  url,
                  // A token is sent as a bearer header; without one the server is called as is (no OAuth from here).
                  headers: token ? { authorization: `Bearer ${token}` } : undefined,
                  oauth: false,
                },
              })
              setName("")
              setUrl("")
              setToken("")
            })
          }}
        >
          <h3>원격 MCP 서버 추가</h3>
          <label>
            이름
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: notion" autoComplete="off" />
          </label>
          <label>
            URL
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" autoComplete="off" />
          </label>
          <label>
            토큰 (선택)
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Bearer 토큰이 필요한 서버만"
              autoComplete="off"
            />
          </label>
          <div className="modal-actions">
            <span className="edit-hint">OAuth 로그인이 필요한 서버는 아직 지원하지 않습니다.</span>
            <button className="btn primary" disabled={!validName || !validUrl || busy !== undefined}>
              추가
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
