import { useCallback, useEffect, useState } from "react"
import type { Gateway } from "../../server/connect"
import type { Connector } from "../../server/connectors"
import { errorText, onEvent, onReconnect } from "../api"

const API = "/agent-api/connectors"
/** The page to come back to after a sign-in. */
export const RETURN = "connector-return"
const STATUS: Record<Connector["status"], string> = {
  connected: "연결됨",
  pending: "연결 중",
  disabled: "꺼짐",
  failed: "실패",
  needs_auth: "로그인 필요",
}
const DOT: Partial<Record<Connector["status"], string>> = { connected: "completed", failed: "error" }
const EMPTY = { name: "", url: "", token: "", clientID: "", clientSecret: "", scope: "" }

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(
    API + path,
    body && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } },
  )
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/** Remote MCP servers the agent can use as tools, in every project. Local (command) servers are left to the config file. */
export function ConnectorSettings() {
  const [servers, setServers] = useState<Connector[]>()
  const [gateway, setGateway] = useState<Gateway["gateway"]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(EMPTY)

  const load = useCallback(async () => {
    try {
      const found = await call<{ connectors: Connector[] } & Partial<Gateway>>("")
      setServers(found.connectors)
      setGateway(found.gateway)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])

  useEffect(() => {
    void load()
    const offReconnect = onReconnect(() => void load())
    const offEvent = onEvent((event) => {
      if (event.type.startsWith("mcp.")) void load()
    })
    return () => {
      offReconnect()
      offEvent()
    }
  }, [load])

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(undefined)
    try {
      await action()
      await load()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const act = (server: Connector, action: string) =>
    run(() => call(`/${encodeURIComponent(server.name)}/${action}`, {}))
  const login = (server: Connector) =>
    run(async () => {
      const { url } = await call<{ url: string }>(`/${encodeURIComponent(server.name)}/login`, {})
      sessionStorage.setItem(RETURN, window.location.hash)
      // This tab goes there and comes back: an installed app on a phone has no other one.
      window.location.assign(url)
    })

  const valid = /^[a-z0-9][a-z0-9_-]{0,40}$/i.test(form.name) && URL.canParse(form.url)
  const field = (key: keyof typeof EMPTY, label: string, placeholder: string, secret = false) => (
    <label>
      {label}
      <input
        type={secret ? "password" : "text"}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        placeholder={placeholder}
        autoComplete="off"
      />
    </label>
  )

  return (
    <div className="settings-section">
      <p className="modal-note">
        원격 MCP 서버를 연결하면 모든 프로젝트에서 에이전트가 그 서버의 도구를 쓸 수 있어요. 웹 검색은 기본으로 들어
        있어요.
      </p>
      {error ? <div className="error-box">{error}</div> : null}
      <ul className="connector-list">
        {servers?.length === 0 ? <li className="files-empty">연결된 커넥터가 없습니다</li> : null}
        {servers?.map((server) => (
          <li key={server.name}>
            <span className={`dot ${DOT[server.status] ?? ""}`} />
            <span className="connector-name">
              {server.title ?? server.name}
              <small>
                {server.title && server.title !== server.name ? `${server.name} · ` : ""}
                {STATUS[server.status]}
                {server.error ? ` · ${server.error}` : ""}
                {server.saved || gateway ? "" : " · 설정 파일에서 관리"}
              </small>
            </span>
            {server.saved ? (
              <>
                {server.status === "needs_auth" && server.oauth ? (
                  <button className="btn primary" disabled={busy} onClick={() => void login(server)}>
                    로그인
                  </button>
                ) : null}
                <button
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => void act(server, server.status === "disabled" ? "enable" : "disable")}
                >
                  {server.status === "disabled" ? "켜기" : "끄기"}
                </button>
                <button
                  className="btn ghost danger"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`${server.name} 커넥터를 삭제할까요? 저장된 로그인도 함께 지워져요.`))
                      void act(server, "remove")
                  }}
                >
                  삭제
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {gateway ? (
        <GatewayNote gateway={gateway} busy={busy} forget={() => void run(() => call("/forget", {}))} />
      ) : (
        <form
          className="connector-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid) return
            void run(async () => {
              await call("", form)
              setForm(EMPTY)
            })
          }}
        >
          <h3>원격 MCP 서버 추가</h3>
          {field("name", "이름", "예: notion")}
          {field("url", "URL", "https://example.com/mcp")}
          <details>
            <summary>인증 직접 설정 (선택)</summary>
            <p className="modal-note">
              보통은 비워 두세요. 로그인이 필요한 서버면 추가한 뒤 로그인 버튼이 나와요. 클라이언트 ID를 직접 발급받는
              서버라면 이 주소를 리디렉션 URI로 등록하세요: <code>{window.location.origin + API}/callback</code>
            </p>
            {field("token", "고정 토큰", "Bearer 토큰을 쓰는 서버만", true)}
            {field("clientID", "OAuth 클라이언트 ID", "")}
            {field("clientSecret", "OAuth 클라이언트 보안 비밀", "", true)}
            {field("scope", "OAuth 범위 (scope)", "")}
          </details>
          <div className="modal-actions">
            <button className="btn primary" disabled={!valid || busy}>
              추가
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

/** Connections are added, graded and removed at the gateway, which this app cannot do for the user. */
function GatewayNote({ gateway, busy, forget }: { gateway: Gateway["gateway"]; busy: boolean; forget: () => void }) {
  return (
    <>
      {gateway.error ? <div className="error-box">연결 게이트웨이에 연결하지 못했어요: {gateway.error}</div> : null}
      <p className="modal-note">
        연결 추가, 도구 등급, 승인은 연결 게이트웨이에서 해요. 토큰은 그곳에만 있고 에이전트는 볼 수 없어요. 바뀐 내용은
        30초 안에 여기에 나타나요.
      </p>
      {gateway.admin ? (
        <div className="modal-actions connector-form">
          <a className="btn primary" href={gateway.admin} target="_blank" rel="noopener noreferrer">
            연결 게이트웨이 열기
          </a>
        </div>
      ) : null}
      {gateway.left.length ? (
        <div className="connector-form">
          <h3>이전 커넥터의 토큰이 남아 있어요</h3>
          <p className="modal-note">
            {gateway.left.join(", ")}: 이제 쓰지 않아요. 연결 게이트웨이에 다시 추가한 뒤 지우고, 각 서비스에서 예전
            권한도 취소하세요. 상태 백업에는 최대 30일 남아요.
          </p>
          <div className="modal-actions">
            <button
              className="btn ghost danger"
              disabled={busy}
              onClick={() => {
                if (confirm("이전 커넥터와 저장된 토큰을 모두 지울까요?")) forget()
              }}
            >
              이전 토큰 지우기
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
