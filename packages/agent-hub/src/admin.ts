/**
 * For admins, at an address of its own: how the app is used, who may use it, their data, the record of it all and the
 * limits. It shows how much people use their agents and never what they write to them.
 */
import { html, pageOf, time, to, type Html } from "@opencode/agent-connect/page"
import { change } from "./admin/actions"
import { data } from "./admin/data"
import { overview } from "./admin/overview"
import { entries, STYLE, type Desk } from "./admin/parts"
import { people, person } from "./admin/people"
import { settings } from "./admin/settings"
import type { Audit } from "./audit"
import type { Care } from "./care"
import type { Cells } from "./cells"
import type { Check } from "./front"
import { Refused, type Members } from "./members"
import type { Usage } from "./usage"

const PAGES = { "/": "현황", "/people": "구성원", "/data": "데이터", "/audit": "기록", "/settings": "설정" }

export function createAdmin(options: {
  check: Check
  members: Members
  cells: Cells
  usage: Usage
  audit: Audit
  care: Care
  /** The address of the app. */
  app: string
}) {
  const { members, cells, usage, audit, care } = options
  const page = (title: string, body: Html, status = 200) => {
    const links = Object.entries(PAGES).map(
      ([path, name]) => html`<a href="${path}" ${name === title ? html`aria-current="page"` : ""}>${name}</a>`,
    )
    return pageOf(html`${links}<a href="${options.app}">에이전트로 가기</a>`, title, body, status, STYLE)
  }

  const desk: Desk = { members, cells, usage, audit, care, page }
  const missing = () => page("없는 페이지예요", html`<a class="button" href="/">처음으로</a>`, 404)

  return async (req: Request): Promise<Response> => {
    const email = await options.check(req)
    const me = email ? await members.find(email) : undefined
    if (!me?.active || me.role !== "admin")
      return pageOf(
        html`<a href="${options.app}">에이전트로 가기</a>`,
        "관리자만 볼 수 있어요",
        html`<p>${email ? `${email} 계정은 관리자가 아니에요. ` : ""}<a href="/login">다른 계정으로 로그인</a></p>`,
        403,
      )
    const url = new URL(req.url)
    try {
      if (req.method === "POST") {
        // The sign-in comes along from any page. The app's own address counts as another site, as its pages are the cells'.
        if (req.headers.get("sec-fetch-site") !== "same-origin")
          return new Response("cross-site request refused", { status: 403 })
        const form = await req.formData()
        // A search, which keeps the addresses of people out of the logs.
        if (url.pathname === "/people") return await people(desk, String(form.get("find") ?? ""))
        return (await change(desk, me, url.pathname, form)) ?? missing()
      }
      if (req.method !== "GET") return new Response("method not allowed", { status: 405 })
      if (url.pathname === "/") return await overview(desk)
      if (url.pathname === "/people") return await people(desk, "", Number(url.searchParams.get("page")))
      if (url.pathname === "/data") return await data(desk)
      if (url.pathname === "/settings") return await settings(desk)
      if (url.pathname === "/audit")
        return page(
          "기록",
          html`<p>관리자가 한 일과 로그인, 한도 도달이 1년 동안 남아요. 최근 300개를 보여요.</p>
            ${entries(await audit.list(300))}`,
        )
      const member = await members.byCell(/^\/people\/(c[a-f0-9]{16})$/.exec(url.pathname)?.[1] ?? "none")
      return member ? await person(desk, member) : missing()
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      const back = req.headers.get("referer")
      const path = back && URL.canParse(back) && new URL(back).host === url.host ? new URL(back).pathname : "/"
      return page(
        "하지 못했어요",
        html`<p class="error">${err.message}</p>
          <a class="button" href="${path}">돌아가기</a>`,
        400,
      )
    }
  }
}
