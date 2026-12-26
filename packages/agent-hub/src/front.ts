/**
 * What the browser reaches: it signs the person in and passes everything on to their own cell. Who is not a member asks to
 * be one by signing in.
 *
 * What a cell answers can have been made by its agent. It is shown only to the person it belongs to, and this address has
 * nothing else on it: who may use the app is managed at another one (admin.ts).
 */
import { html, pageOf } from "@opencode/agent-connect/page"
import type { Audit } from "./audit"
import type { Cells } from "./cells"
import type { Keys } from "./keys"
import type { Members } from "./members"
import { today } from "./usage"

export type Check = (req: Request) => Promise<string | undefined>

const HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authorization", "te", "trailer"]
/** The hub's word on who asks; and the sign-in itself, which a cell could use elsewhere. */
const OURS = [
  "cookie",
  "authorization",
  "x-serverless-authorization",
  "x-agent-user",
  "x-goog-iap-jwt-assertion",
  "x-goog-authenticated-user-email",
  "x-goog-authenticated-user-id",
]

/** What stays behind when a request is passed on. */
export const NOT_PASSED = [...HOP, ...OURS]

const page = (title: string, text: string, status: number) =>
  pageOf(html`<a href="/">Agent</a><a href="/login">다른 계정으로 로그인</a>`, title, html`<p>${text}</p>`, status)

export function createFront(options: { check: Check; members: Members; cells: Cells; keys: Keys; audit: Audit }) {
  const { members, cells, keys } = options

  return async (req: Request): Promise<Response> => {
    const email = await options.check(req)
    if (!email) return page("로그인이 필요해요", "회사 계정으로 다시 로그인해 주세요.", 401)
    const member = await members.find(email)
    if (!member) {
      const asked = await members.ask(email)
      if (asked === "new") await options.audit.add("member.ask", email)
      if (asked === "declined") return page("신청이 거절됐어요", `${email} · 관리자에게 문의해 주세요.`, 403)
      if (asked === "full")
        return page("지금은 신청할 수 없어요", "기다리는 신청이 많아요. 관리자에게 알려 주세요.", 503)
      return page(
        "사용을 신청했어요",
        `${email} · 관리자가 허락하면 바로 쓸 수 있어요. 나중에 이 주소로 다시 들어오세요.`,
        403,
      )
    }
    if (!member.active) return page("사용이 중지됐어요", "관리자에게 문의해 주세요.", 403)
    void options.audit.once(`${member.cell} in ${today()}`, "sign-in", member.email)
    void members.saw(member).catch((err: Error) => console.error(`members: ${err.message}`))

    const halt = member.halt ?? 0
    if (halt > Date.now()) {
      const res = page("에이전트를 다시 준비하고 있어요", "1분쯤 걸려요. 준비되면 저절로 넘어가요.", 503)
      res.headers.set("refresh", "3")
      return res
    }
    const starting = cells.ready(member.cell, halt) ? undefined : cells.start(member.cell)
    if (starting) {
      // Somebody looks at a page: say what is going on instead of leaving it blank.
      const soon = Bun.sleep(300).then(() => undefined)
      const waits = req.headers.get("sec-fetch-mode") === "navigate" ? soon : undefined
      const url = await Promise.race([starting, ...(waits ? [waits] : [])]).catch((err: Error) => {
        console.error(`front: ${err.message}`)
        return null
      })
      if (url === null) return page("시작하지 못했어요", "잠시 뒤 다시 시도해 주세요.", 503)
      if (!url) {
        starting.catch((err: Error) => console.error(`front: ${err.message}`))
        const res = page("에이전트를 깨우고 있어요", "몇 초면 돼요. 준비되면 저절로 넘어가요.", 200)
        res.headers.set("refresh", "1")
        return res
      }
    }
    const cell = cells.ready(member.cell, halt)
    if (!cell) return new Response("starting", { status: 503, headers: { "retry-after": "2" } })

    const from = new URL(req.url)
    const headers = new Headers(req.headers)
    for (const name of NOT_PASSED) headers.delete(name)
    headers.set("host", cell.host)
    for (const [name, value] of Object.entries((await cells.pass?.(cell)) ?? {})) headers.set(name, value)
    headers.set("x-agent-user", await keys.sign(`cell:${member.cell}`, { email: member.email, role: member.role }, 60))
    const res = await fetch(new URL(from.pathname + from.search, cell), {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      redirect: "manual",
      signal: req.signal,
      // @ts-expect-error Bun streams request bodies
      duplex: "half",
      decompress: false,
    }).catch((err: Error) => {
      if (!req.signal.aborted) console.error(`front: ${member.cell}: ${err.message}`)
      return new Response("starting", { status: 503, headers: { "retry-after": "2" } })
    })
    const out = new Headers(res.headers)
    // A cookie for a parent domain would reach the other addresses of the company.
    for (const name of [...HOP, "set-cookie"]) out.delete(name)
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out })
  }
}
