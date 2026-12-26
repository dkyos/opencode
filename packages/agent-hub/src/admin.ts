/** Who may use the app: a page for admins, at an address of its own. */
import { html, pageOf, time, to } from "@opencode/agent-connect/page"
import type { Cells } from "./cells"
import type { Check } from "./front"
import { Refused, type Member, type Members } from "./members"

export function createAdmin(options: { check: Check; members: Members; cells: Cells; app: string }) {
  const { members, cells } = options
  const nav = html`<a href="/">구성원 관리</a><a href="${options.app}">에이전트로 가기</a>`

  async function home(me: Member) {
    const list = await members.list()
    return pageOf(
      nav,
      "구성원",
      html`<p>
          ${list.filter((item) => item.active).length}명이 쓰고 있어요. 대화와 파일은 사람마다 따로 저장돼요. 이
          화면에서는 내용을 볼 수 없어요.
        </p>
        <form method="post" action="/add">
          <label
            >이메일<input
              name="emails"
              required
              autocomplete="off"
              placeholder="hong@example.com, kim@example.com"
            /><small>여러 명은 쉼표나 빈칸으로 나눠 적으세요.</small></label
          >
          <button>추가</button>
        </form>
        <h2>전체 ${list.length}명</h2>
        ${list.map(
          (item) =>
            html`<div class="row">
              <div>
                <b>${item.email}</b>
                <br /><span
                  >${item.role === "admin" ? "관리자" : "구성원"}${item.active ? "" : " · 중지됨"}${item.email ===
                  me.email
                    ? " · 나"
                    : ""}
                  · ${item.seen ? `마지막 사용 ${time(item.seen)}` : "아직 안 씀"}</span
                >
              </div>
              <div class="bar">
                ${item.active
                  ? change(
                      item,
                      "role",
                      item.role === "admin" ? "member" : "admin",
                      item.role === "admin" ? "구성원으로" : "관리자로",
                    )
                  : ""}
                ${change(item, "active", item.active ? "no" : "yes", item.active ? "사용 중지" : "다시 사용")}
              </div>
            </div>`,
        )}`,
    )
  }
  const change = (item: Member, name: string, value: string, label: string) =>
    html`<form method="post" action="/change">
      <input type="hidden" name="email" value="${item.email}" /><button class="plain" name="${name}" value="${value}">
        ${label}
      </button>
    </form>`

  async function edit(form: FormData) {
    const email = String(form.get("email") ?? "")
    const role = form.get("role")
    if (role === "admin" || role === "member") return void (await members.change(email, { role }))
    const active = form.get("active")
    if (active === "yes") {
      const member = await members.change(email, { active: true })
      return members.close(member.cell, false)
    }
    if (active !== "no") throw new Refused("다시 시도해 주세요.")
    // From here on the person gets nowhere. The cell may still save, and then its key ends too.
    const member = await members.change(email, { active: false })
    await cells.stop(member.cell)
    await members.close(member.cell, true)
    await cells.stop(member.cell)
  }

  return async (req: Request): Promise<Response> => {
    const email = await options.check(req)
    const me = email ? await members.find(email) : undefined
    if (!me?.active || me.role !== "admin")
      return pageOf(nav, "관리자만 볼 수 있어요", html`<p>관리자에게 문의해 주세요.</p>`, 403)
    const { pathname } = new URL(req.url)
    try {
      if (req.method === "GET" && pathname === "/") return await home(me)
      if (req.method !== "POST") return pageOf(nav, "없는 페이지예요", html`<p></p>`, 404)
      // The sign-in comes along from any page; the app's own address counts as another site here, as its pages are the cells'.
      if (req.headers.get("sec-fetch-site") !== "same-origin")
        return new Response("cross-site request refused", { status: 403 })
      const form = await req.formData()
      if (pathname === "/add") await members.add(String(form.get("emails") ?? ""))
      if (pathname === "/change") await edit(form)
      return to("/")
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      return pageOf(
        nav,
        "하지 못했어요",
        html`<p class="error">${err.message}</p>
          <a class="button" href="/">돌아가기</a>`,
        400,
      )
    }
  }
}
