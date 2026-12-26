/** The user's side: connections with their tools, approvals and the log. Plain pages without scripts. */
import type { Approval, Approvals } from "./approvals"
import type { Check } from "./auth"
import { Refused, type Connection, type Connections } from "./connections"
import { css } from "./style"
import type { Log } from "./log"
import { confirmed, gradeOf, isOrder, suggest, toolHash, type Grade, type Tool } from "./policy"

const GRADES: Record<Grade, string> = { read: "읽기", write: "쓰기 (매번 승인)", block: "차단" }
const STATES: Record<Approval["state"], string> = {
  waiting: "기다리는 중",
  approved: "승인함 · 실행 대기",
  denied: "거절함",
  running: "실행 중",
  done: "실행 완료",
  failed: "실행했지만 오류",
  unknown: "결과를 알 수 없음",
}
const OUTCOMES = {
  ok: "성공",
  error: "오류",
  denied: "거절",
  expired: "시간 지남",
  blocked: "차단",
  unknown: "알 수 없음",
}

export function createAdminSide(options: {
  connections: Connections
  approvals: Approvals
  log: Log
  check: Check
  /** This service's own address, where sign-ins come back to. */
  origin: string
}) {
  const { connections, approvals, log } = options

  async function home() {
    const [list, asked] = await Promise.all([connections.list(), approvals.list()])
    const open = asked.filter(approvals.open)
    return page(
      "연결",
      html`${open.length
          ? html`<section class="wait">
              <h2>승인을 기다리는 쓰기 ${open.length}건</h2>
              ${open.map(
                (item) =>
                  html`<a class="row" href="/approvals/${item.id}"
                    ><b>${item.title} · ${item.tool.title ?? item.tool.name}</b><span>${ago(item.created)}</span></a
                  >`,
              )}
            </section>`
          : ""}
        <section>
          <h2>내 연결</h2>
          ${list.length
            ? list.map(
                (item) =>
                  html`<a class="row" href="/connections/${item.name}"
                    ><b>${item.title}</b
                    ><span
                      >${host(item.url)}${item.disabled ? " · 꺼짐" : ""}${item.readOnly ? " · 읽기 전용" : ""}</span
                    ></a
                  >`,
              )
            : html`<p>아직 연결이 없어요. 아래에서 첫 MCP 서버를 추가하세요.</p>`}
        </section>
        <section>
          <h2>연결 추가</h2>
          <form method="post" action="/connections">
            <label
              >이름<input
                name="name"
                required
                pattern="[a-z0-9][a-z0-9_\\-]{0,40}"
                placeholder="openwiki"
                autocomplete="off"
              /><small>영문 소문자. 도구 이름 앞에 붙어요.</small></label
            >
            <label>표시 이름<input name="title" placeholder="OpenWiki" autocomplete="off" /></label>
            <label>주소<input name="url" type="url" required placeholder="https://example.com/mcp" /></label>
            <fieldset>
              <legend>로그인 방식</legend>
              <label class="in"><input type="radio" name="auth" value="oauth" checked /> 로그인 (OAuth)</label>
              <label class="in"><input type="radio" name="auth" value="token" /> 고정 토큰</label>
              <label class="in"><input type="radio" name="auth" value="none" /> 없음</label>
            </fieldset>
            <label
              >토큰<input name="token" type="password" autocomplete="off" /><small
                >고정 토큰을 골랐을 때만 써요.</small
              ></label
            >
            <details>
              <summary>OAuth 세부 설정</summary>
              <label>클라이언트 ID<input name="clientID" autocomplete="off" /></label>
              <label>클라이언트 비밀번호<input name="clientSecret" type="password" autocomplete="off" /></label>
              <label>범위<input name="scope" autocomplete="off" /></label>
              <p>직접 등록할 때 쓸 돌아올 주소: <code>${options.origin}/oauth/callback</code></p>
            </details>
            <label class="in"><input type="checkbox" name="readOnly" /> 읽기 전용으로 잠그기</label>
            <label class="in"><input type="checkbox" name="broker" /> 증권 계좌 연결 (읽기 전용, 주문 도구 차단)</label>
            <button>추가</button>
          </form>
        </section>`,
    )
  }

  async function connectionPage(connection: Connection, refresh: boolean) {
    let problem = ""
    if (refresh)
      await connections.tools(connection).catch((err: Error) => {
        problem = err.message
      })
    const catalog = await connections.seen(connection.name)
    const tools = catalog?.tools ?? []
    const open = tools.filter((tool) => !confirmed(connection, tool)).length
    const at = `/connections/${connection.name}`
    return page(
      connection.title,
      html`<p class="where">${connection.url}</p>
        ${problem ? html`<p class="error">도구를 불러오지 못했어요: ${problem}</p>` : ""}
        <div class="bar">
          ${connection.auth === "oauth" ? post(`${at}/login`, "로그인") : ""}
          <a class="button" href="${at}?refresh=1">도구 새로 고침</a>
          ${post(`${at}/${connection.disabled ? "enable" : "disable"}`, connection.disabled ? "켜기" : "끄기")}
        </div>
        ${connection.broker
          ? html`<p class="note">증권 계좌 연결이에요. 쓰기는 모두 막고, 주문 도구는 등급과 상관없이 차단해요.</p>`
          : connection.readOnly
            ? html`<p class="note">읽기 전용 연결이에요. 쓰기 도구는 차단해요.</p>`
            : ""}
        ${tools.length
          ? html`<form method="post" action="${at}/grades">
              <h2>도구 ${tools.length}개</h2>
              <p>
                ${open ? `${open}개는 아직 확정하지 않았어요. 그동안은 쓰기나 차단으로 다뤄요.` : "모두 확정했어요."}
                읽기로 두면 묻지 않고 실행돼요. 서버의 설명은 참고만 하세요.
              </p>
              ${tools.map((tool) => toolRow(connection, tool))}
              <button>이대로 확정</button>
            </form>`
          : html`<p>아직 도구를 불러오지 않았어요.${connection.auth === "oauth" ? " 먼저 로그인하세요." : ""}</p>`}
        <details class="danger">
          <summary>연결 삭제</summary>
          <p>저장된 토큰도 지워요. 서비스에서 발급한 권한은 그 서비스에서 따로 취소하세요.</p>
          ${post(`${at}/remove`, "삭제")}
        </details>`,
    )
  }

  function toolRow(connection: Connection, tool: Tool) {
    const sure = confirmed(connection, tool)
    const order = connection.broker && isOrder(tool)
    const now = gradeOf(connection, tool)
    const guess = suggest(tool)
    const locked = connection.readOnly || connection.broker
    const picked = sure || order ? now : guess === "write" && locked ? "block" : guess
    const choices = (["read", "write", "block"] as const).filter((grade) =>
      order ? grade === "block" : grade !== "write" || !locked,
    )
    return html`<div class="tool">
      <div>
        ${tool.title ? html`<b>${tool.title}</b> ` : ""}<code>${tool.name}</code>${sure
          ? ""
          : html` <mark>확정 필요</mark>`}
        <p>${(tool.description ?? "").slice(0, 400)}</p>
      </div>
      <input type="hidden" name="tool" value="${tool.name}" /><input
        type="hidden"
        name="hash"
        value="${toolHash(tool)}"
      />
      <select name="grade" aria-label="${tool.name} 등급">
        ${choices.map(
          (grade) =>
            html`<option value="${grade}" ${grade === picked ? raw(" selected") : ""}>${GRADES[grade]}</option>`,
        )}
      </select>
    </div>`
  }

  function approvalPage(item: Approval) {
    const open = approvals.open(item)
    const rows = Object.entries(item.args)
    return page(
      open ? "이 쓰기를 승인할까요?" : "쓰기 승인",
      html`<dl>
          <dt>보낼 곳</dt>
          <dd><b>${item.title}</b><br />${item.url}</dd>
          <dt>도구</dt>
          <dd>${item.tool.title ? html`<b>${item.tool.title}</b> ` : ""}<code>${item.tool.name}</code></dd>
          <dt>요청</dt>
          <dd>
            ${time(item.created)}${item.session
              ? html`<br /><small>대화 ${item.session} (채팅 앱이 알려준 값)</small>`
              : ""}
          </dd>
          ${open
            ? ""
            : html`<dt>상태</dt>
                <dd>
                  ${item.state === "waiting" ? "시간이 지났어요" : STATES[item.state]}${item.note
                    ? html`<br /><small>${item.note}</small>`
                    : ""}
                </dd>`}
        </dl>
        ${rows.length
          ? html`<h2>보낼 내용</h2>
              ${rows.map(
                ([key, value]) =>
                  html`<h3>${key}</h3>
                    <pre>${visible(typeof value === "string" ? value : JSON.stringify(value, null, 2))}</pre>`,
              )}`
          : open
            ? html`<p>함께 보내는 내용은 없어요.</p>`
            : ""}
        ${open
          ? html`<form method="post" action="/approvals/${item.id}" class="answer">
                <input type="hidden" name="args" value="${item.argsHash}" />
                <button name="answer" value="no" class="plain">거절</button>
                <button name="answer" value="yes">승인하고 보내기</button>
              </form>
              <p><small>${time(item.expires)}까지 답하지 않으면 보내지 않아요. 한 번만 실행돼요.</small></p>`
          : html`<p>이 창을 닫고 채팅으로 돌아가세요.</p>`}`,
    )
  }

  async function logPage() {
    const list = await log.list()
    return page(
      "기록",
      list.length
        ? html`<div class="log">
            ${list.map(
              (item) =>
                html`<div>
                  <small>${time(item.at)}</small><b>${item.connection} · ${item.tool}</b
                  ><span
                    >${{ read: "읽기", write: "쓰기", block: "차단" }[item.grade]} ·
                    ${OUTCOMES[item.outcome]}${item.ms === undefined ? "" : ` · ${item.ms}ms`}${item.by
                      ? ` · ${item.by}`
                      : ""}</span
                  ><code>${visible(item.input)}</code>${item.note ? html`<small>${item.note}</small>` : ""}
                </div>`,
            )}
          </div>`
        : html`<p>아직 호출이 없어요. 90일 동안 보관해요.</p>`,
    )
  }

  async function change(req: Request, path: string[], user: string) {
    const form = await req.formData()
    const text = (key: string) => String(form.get(key) ?? "")
    const [section, name = "", action] = path
    if (section === "connections" && !name) {
      const kind = text("auth")
      if (kind === "token" && !text("token").trim()) throw new Refused("토큰을 넣어 주세요.")
      const added = await connections.add({
        name: text("name"),
        title: text("title"),
        url: text("url"),
        token: kind === "token" ? text("token") : undefined,
        oauth: kind === "oauth",
        clientID: text("clientID"),
        clientSecret: text("clientSecret"),
        scope: text("scope"),
        readOnly: form.has("readOnly"),
        broker: form.has("broker"),
      })
      return to(`/connections/${added.name}${added.auth === "oauth" ? "" : "?refresh=1"}`)
    }
    if (section === "connections") {
      const connection = await connections.get(name)
      if (!connection) return missing()
      const back = `/connections/${name}`
      if (action === "login") {
        const url = await connections.login(name, `${options.origin}/oauth/callback`)
        // A link and no redirect: the address comes from the server, so the user sees where it leads.
        return page(
          "로그인",
          html`<p><b>${url.host}</b>에서 로그인하고 돌아와요. 아는 주소인지 확인하세요.</p>
            <a class="button" href="${url.href}" rel="noreferrer">${url.host}로 가기</a>`,
        )
      }
      if (action === "enable" || action === "disable") {
        await connections.update(name, (item) => ({ ...item, disabled: action === "disable" }))
        return to(back)
      }
      if (action === "remove") {
        await connections.remove(name)
        return to("/")
      }
      if (action === "grades") {
        const hashes = form.getAll("hash").map(String)
        const grades = form.getAll("grade").map(String)
        await connections.grade(
          name,
          form.getAll("tool").map((tool, i) => {
            const grade = grades[i]
            if (grade !== "read" && grade !== "write" && grade !== "block") throw new Refused("등급이 올바르지 않아요.")
            return { tool: String(tool), hash: hashes[i] ?? "", grade }
          }),
        )
        return to(back)
      }
    }
    if (section === "approvals" && name) {
      const answer = text("answer")
      if (answer !== "yes" && answer !== "no") throw new Refused("다시 시도해 주세요.")
      const item = await approvals.answer(name, text("args"), answer === "yes", user)
      if (!item) throw new Refused("이미 답했거나 시간이 지난 요청이에요.")
      return to(`/approvals/${name}`)
    }
    return missing()
  }

  async function route(req: Request, user: string) {
    const url = new URL(req.url)
    const path = url.pathname.split("/").filter(Boolean)
    if (req.method === "POST") {
      // The IAP cookie comes along from any site, but only this one's own pages may post.
      if (req.headers.get("sec-fetch-site") !== "same-origin")
        return new Response("cross-site request refused", { status: 403 })
      return change(req, path, user)
    }
    if (req.method !== "GET") return new Response("method not allowed", { status: 405 })
    if (path.length === 0) return home()
    if (url.pathname === "/log") return logPage()
    if (url.pathname === "/oauth/callback")
      return to(`/connections/${await connections.finish(url.searchParams)}?refresh=1`)
    const [section, name = ""] = path
    if (path.length === 2 && section === "connections") {
      const connection = await connections.get(name)
      return connection ? connectionPage(connection, url.searchParams.has("refresh")) : missing()
    }
    if (path.length === 2 && section === "approvals") {
      const item = await approvals.read(name)
      return item ? approvalPage(item) : missing()
    }
    return missing()
  }

  return async (req: Request): Promise<Response> => {
    const user = await options.check(req)
    if (!user) return new Response("forbidden", { status: 403 })
    return route(req, user).catch((err: Error) => {
      if (!(err instanceof Refused)) console.error(`admin: ${err.stack ?? err}`)
      return page(
        "하지 못했어요",
        html`<p class="error">${err.message}</p>
          <a class="button" href="/">처음으로</a>`,
        err instanceof Refused ? 400 : 502,
      )
    })
  }
}

// ── pages ───────────────────────────────────────────────────────────────────

type Html = { html: string }
const raw = (text: string): Html => ({ html: text })
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
type Part = string | number | Html | Part[]
const render = (part: Part): string =>
  Array.isArray(part) ? part.map(render).join("") : typeof part === "object" ? part.html : escape(String(part))
/** Everything put in is escaped, unless it is html itself. */
const html = (strings: TemplateStringsArray, ...parts: Part[]): Html =>
  raw(strings.reduce((all, text, i) => all + render(parts[i - 1]!) + text))

/** Shows characters that would hide or turn around what is really sent. */
export const visible = (text: string) =>
  text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0]|[\u{e0000}-\u{e007f}]/gu,
    (char) => `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`,
  )

const post = (action: string, label: string) =>
  html`<form method="post" action="${action}"><button class="plain">${label}</button></form>`
const host = (url: string) => new URL(url).host
const time = (at: number) =>
  new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" })
const ago = (at: number) => `${Math.max(0, Math.round((Date.now() - at) / 60_000))}분 전`
const to = (location: string) => new Response(null, { status: 303, headers: { location } })
const missing = () => page("없는 페이지예요", html`<a class="button" href="/">처음으로</a>`, 404)

function page(title: string, body: Html, status = 200) {
  const text = html`<!doctype html>
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>${title}</title>
        <style>
          ${raw(css)}
        </style>
      </head>
      <body>
        <nav><a href="/">연결 게이트웨이</a><a href="/log">기록</a></nav>
        <main>
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`
  return new Response(text.html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cross-origin-opener-policy": "same-origin",
    },
  })
}
