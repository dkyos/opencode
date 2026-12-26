/**
 * For admins, at an address of its own: how the app is used, who may use it, their data, the record of it all and the
 * limits. It shows how much people use their agents and never what they write to them.
 */
import { html, pageOf, time, to, type Html } from "@opencode/agent-connect/page"
import { ACTS, type Audit } from "./audit"
import type { Care } from "./care"
import type { Cells, Status } from "./cells"
import type { Check } from "./front"
import { Refused, type Member, type Members } from "./members"
import { limitsOf, monthOf, none, sum, today, total, type Count, type Month, type Settings, type Usage } from "./usage"

const PAGE = 50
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

  // ── 현황 ──
  async function overview() {
    const [list, asking, month, set, running, saved] = await Promise.all([
      members.list(),
      members.requests(),
      usage.list(),
      usage.settings(),
      cells.running(),
      care.all(),
    ])
    const day = today()
    const all = sum([...month.values()].map(total))
    const now = sum([...month.values()].map((item) => item.days[day] ?? none()))
    const active = list.filter((item) => item.active)
    const used = list.filter((item) => month.get(item.cell)?.days[day]?.calls)
    const on = new Map(running.map((item) => [item.id, item]))
    const near = active.flatMap((member) => {
      const [limits, spent] = [limitsOf(member, set), month.get(member.cell)]
      const [d, m] = [spent?.days[day]?.cost ?? 0, total(spent).cost]
      if (m >= limits.month * 0.8) return [{ member, text: `이번 달 ${usd(m)} / ${usd(limits.month)}` }]
      return d >= limits.day * 0.8 ? [{ member, text: `오늘 ${usd(d)} / ${usd(limits.day)}` }] : []
    })
    const left = list.filter((item) => !item.active && saved.has(item.cell))
    const shown = list
      .filter((item) => on.has(item.cell) || month.get(item.cell))
      .sort((a, b) => total(month.get(b.cell)).cost - total(month.get(a.cell)).cost)
    return page(
      "현황",
      html`<dl class="tiles">
          <div>
            <dt>오늘 쓴 사람</dt>
            <dd>${used.length}<small> / ${active.length}명</small></dd>
          </div>
          <div>
            <dt>지금 켜진 에이전트</dt>
            <dd>${running.length}<small>개</small></dd>
          </div>
          <div>
            <dt>오늘 모델 비용</dt>
            <dd>${usd(now.cost)}</dd>
          </div>
          <div>
            <dt>이번 달 모델 비용</dt>
            <dd>${usd(all.cost)}<small> / ${usd(set.company)}</small></dd>
            ${meter(all.cost, set.company)}
          </div>
        </dl>
        ${asking.length || near.length || left.length
          ? html`<h2>확인할 것</h2>
              ${asking.length
                ? html`<a class="row" href="/people"
                    ><b>사용 신청 ${asking.length}건</b><span>허락을 기다려요</span></a
                  >`
                : ""}
              ${near.map(
                ({ member, text }) =>
                  html`<a class="row" href="/people/${member.cell}"
                    ><b>${member.email}</b><span>한도에 가까워요 · ${text}</span></a
                  >`,
              )}
              ${left.map(
                (member) =>
                  html`<a class="row" href="/people/${member.cell}"
                    ><b>${member.email}</b><span>사용 중지됨 · 데이터가 남아 있어요</span></a
                  >`,
              )}`
          : ""}
        <h2>날짜별 모델 비용</h2>
        ${chart(dayCosts([...month.values()]))}
        <h2>사람별 사용</h2>
        ${shown.length ? table(shown.slice(0, PAGE), month, set, on) : html`<p>이번 달에는 아직 사용이 없어요.</p>`}
        ${shown.length > PAGE
          ? html`<p><small>많이 쓴 ${PAGE}명만 보여요. 나머지는 구성원에서 볼 수 있어요.</small></p>`
          : ""}
        <p>
          <small
            >얼마나 쓰는지만 보이고, 대화 내용은 보이지 않아요. 비용은 모델 정가로 계산한 값이라 실제 청구액과 조금 다를
            수 있어요.</small
          >
        </p>`,
    )
  }

  const table = (list: Member[], month: Map<string, Month>, set: Settings, on: Map<string, Status>) =>
    html`<div class="wide">
      <table>
        <thead>
          <tr>
            <th>구성원</th>
            <th>상태</th>
            <th class="n">오늘</th>
            <th class="n">이번 달</th>
            <th class="n">호출</th>
            <th class="n">실패</th>
            <th class="n">한도로 막힘</th>
          </tr>
        </thead>
        <tbody>
          ${list.map((member) => {
            const spent = month.get(member.cell)
            const all = total(spent)
            return html`<tr>
              <td><a href="/people/${member.cell}">${member.email}</a></td>
              <td>${stateOf(member, on.get(member.cell))}</td>
              <td class="n">${usd(spent?.days[today()]?.cost ?? 0)}</td>
              <td class="n">${usd(all.cost)}<small> / ${usd(limitsOf(member, set).month)}</small></td>
              <td class="n">${count(all.calls)}</td>
              <td class="n">${count(all.failed)}</td>
              <td class="n">${count(all.refused)}</td>
            </tr>`
          })}
        </tbody>
      </table>
    </div>`

  // ── 구성원 ──
  async function people(find = "", number = 1) {
    const [all, asking, month, set, running] = await Promise.all([
      members.list(),
      members.requests(),
      usage.list(),
      usage.settings(),
      cells.running(),
    ])
    const list = all.filter((item) => item.email.includes(find.trim().toLowerCase()))
    const last = Math.max(1, Math.ceil(list.length / PAGE))
    const at = Math.min(last, Math.max(1, number || 1))
    return page(
      "구성원",
      html`${asking.length && !find
          ? html`<h2>사용 신청 ${asking.length}건</h2>
              <p><small>모르는 사람이면 거절하세요. 허락하면 바로 쓸 수 있고, 모델 비용이 들어요.</small></p>
              ${asking.map(
                (item) =>
                  html`<div class="row">
                    <div><b>${item.email}</b><br /><span>${time(item.at)}</span></div>
                    <form method="post" action="/people/answer" class="bar">
                      <input type="hidden" name="email" value="${item.email}" />
                      <button name="answer" value="yes" aria-label="${item.email} 허락">허락</button>
                      <button name="answer" value="no" class="plain" aria-label="${item.email} 거절">거절</button>
                    </form>
                  </div>`,
              )}`
          : ""}
        <details ${all.length < 2 && !asking.length ? "open" : ""}>
          <summary>구성원 추가</summary>
          <form method="post" action="/people/add">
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
        </details>
        <form method="post" action="/people" class="find">
          <input name="find" value="${find}" aria-label="이메일로 찾기" placeholder="이메일로 찾기" /><button
            class="plain"
          >
            찾기
          </button>
        </form>
        <h2>
          ${find
            ? `찾은 사람 ${list.length}명`
            : `전체 ${all.length}명 · 사용 중 ${all.filter((item) => item.active).length}명`}
        </h2>
        ${list.length
          ? table(
              find ? list.slice(0, 200) : list.slice((at - 1) * PAGE, at * PAGE),
              month,
              set,
              new Map(running.map((item) => [item.id, item])),
            )
          : html`<p>그런 이메일의 구성원이 없어요.</p>`}
        ${!find && last > 1
          ? html`<div class="bar">
              ${Array.from(
                { length: last },
                (_, i) =>
                  html`<a class="button" ${i + 1 === at ? html`aria-current="page"` : ""} href="/people?page=${i + 1}"
                    >${i + 1}</a
                  >`,
              )}
            </div>`
          : ""}`,
    )
  }

  async function person(member: Member) {
    const [spent, set, running, log] = await Promise.all([
      usage.read(member.cell),
      usage.settings(),
      cells.running(),
      audit.list(),
    ])
    const status = running.find((item) => item.id === member.cell)
    const [limits, all, now] = [limitsOf(member, set), total(spent), spent?.days[today()] ?? none()]
    const versions = await care.versions(member)
    const due = care.due(member, set.keep)
    const act = (name: string, label: string, extra: Html | string = "") =>
      html`<form method="post" action="/people/${member.cell}/${name}">
        ${extra}<button class="plain">${label}</button>
      </form>`
    return page(
      member.email,
      html`<p>
          ${member.role === "admin" ? "관리자" : "구성원"} ·
          ${stateOf(member, status)}${status
            ? ` · 켠 시각 ${time(status.since)}${status.memory ? ` · 메모리 ${bytes(status.memory)}` : ""}`
            : ""}
          · ${member.seen ? `마지막 사용 ${time(member.seen)}` : "아직 안 씀"}
        </p>
        <div class="bar">
          ${member.active
            ? act(
                "role",
                member.role === "admin" ? "구성원으로 바꾸기" : "관리자로 바꾸기",
                html`<input type="hidden" name="role" value="${member.role === "admin" ? "member" : "admin"}" />`,
              )
            : ""}
          ${status ? act("restart", "에이전트 다시 시작") : ""}
          ${member.active ? act("stop", "사용 중지") : act("resume", "다시 사용")}
        </div>
        ${member.active
          ? ""
          : html`<p class="note">
              ${member.left ? `${time(member.left)}부터 ` : ""}사용이 중지됐어요.
              ${versions.length
                ? due
                  ? `데이터는 ${time(due)} 이후 자동으로 삭제돼요.`
                  : "데이터는 삭제하기 전까지 남아 있어요."
                : "남은 데이터가 없어요."}
            </p>`}
        <h2>사용량</h2>
        <dl class="tiles">
          <div>
            <dt>오늘</dt>
            <dd>${usd(now.cost)}<small> / ${usd(limits.day)}</small></dd>
            ${meter(now.cost, limits.day)}
          </div>
          <div>
            <dt>이번 달</dt>
            <dd>${usd(all.cost)}<small> / ${usd(limits.month)}</small></dd>
            ${meter(all.cost, limits.month)}
          </div>
          <div>
            <dt>모델 호출</dt>
            <dd>${count(all.calls)}<small>번</small></dd>
          </div>
          <div>
            <dt>실패 / 한도로 막힘</dt>
            <dd>${count(all.failed)}<small> / ${count(all.refused)}</small></dd>
          </div>
        </dl>
        ${spent ? chart(dayCosts([spent])) : ""}
        ${spent && Object.keys(spent.models).length
          ? html`<h3>모델별</h3>
              ${Object.entries(spent.models)
                .sort((a, b) => b[1].cost - a[1].cost)
                .map(
                  ([name, item]) =>
                    html`<div class="row"><b>${name}</b><span>${usd(item.cost)} · ${count(item.calls)}번</span></div>`,
                )}`
          : ""}
        <h2>개인 한도</h2>
        <form method="post" action="/people/${member.cell}/limits">
          <div class="two">
            ${field("day", "하루 (달러)", member.limits?.day, `비워 두면 공통 ${usd(set.day)}`)}${field(
              "month",
              "한 달 (달러)",
              member.limits?.month,
              `비워 두면 공통 ${usd(set.month)}`,
            )}
          </div>
          <button class="plain">한도 저장</button>
        </form>
        <h2>데이터</h2>
        ${versions.length
          ? html`<p>
                대화, 파일, 기억이 함께 저장돼요. 마지막 저장
                ${time(versions.find((item) => item.current)?.at ?? versions[0]!.at)} · 전체
                ${bytes(versions.reduce((n, item) => n + item.size, 0))}
              </p>
              <details>
                <summary>이전 버전으로 되돌리기 (${versions.length}개)</summary>
                <p><small>에이전트를 잠시 끄고 그때의 대화와 파일로 돌아가요. 지금 상태도 버전으로 남아요.</small></p>
                ${versions.map(
                  (item) =>
                    html`<div class="row">
                      <div>
                        <b>${clock(item.at)}</b><br /><span
                          >${bytes(item.size)}${item.current ? " · 지금 쓰는 버전" : ""}</span
                        >
                      </div>
                      ${item.current
                        ? ""
                        : act(
                            "restore",
                            "되돌리기",
                            html`<input type="hidden" name="generation" value="${item.generation}" />`,
                          )}
                    </div>`,
                )}
              </details>
              ${member.active
                ? html`<p><small>내려받기와 삭제는 사용을 중지한 뒤에 할 수 있어요.</small></p>`
                : html`<details>
                      <summary>내려받기</summary>
                      <form method="post" action="/people/${member.cell}/export">
                        <label
                          >이유<input
                            name="reason"
                            required
                            minlength="5"
                            autocomplete="off"
                            placeholder="업무 인계"
                          /><small>대화 내용이 들어 있어요. 누가 왜 내려받았는지 기록에 남아요.</small></label
                        >
                        <button class="plain">압축 파일 내려받기</button>
                      </form>
                    </details>
                    <details>
                      <summary>모두 삭제</summary>
                      <form method="post" action="/people/${member.cell}/delete">
                        <label
                          >확인을 위해 이메일을 적어 주세요<input
                            name="confirm"
                            required
                            autocomplete="off"
                            placeholder="${member.email}"
                          /><small
                            >대화, 파일, 기억, 이전 버전, 외부 연결과 그 토큰이 삭제돼요. 되돌릴 수 없어요. 사용량과
                            기록은 남아요.</small
                          ></label
                        >
                        <button class="stop">모두 삭제</button>
                      </form>
                    </details>`}`
          : html`<p>저장된 데이터가 없어요.</p>
              ${member.active ? "" : act("remove", "목록에서 제거")}`}
        <h2>기록</h2>
        ${entries(log.filter((item) => item.whom === member.email || item.by === member.email).slice(0, 20))}`,
    )
  }

  // ── 데이터 ──
  async function data() {
    const [list, set, saved] = await Promise.all([members.list(), usage.settings(), care.all()])
    const rows = list
      .map((member) => ({ member, versions: saved.get(member.cell) ?? [], due: care.due(member, set.keep) }))
      .filter((row) => row.versions.length)
      .map((row) => ({ ...row, size: row.versions.reduce((n, item) => n + item.size, 0) }))
      .sort((a, b) => Number(a.member.active) - Number(b.member.active) || b.size - a.size)
    return page(
      "데이터",
      html`<p>
          ${rows.length}명의 데이터 ${bytes(rows.reduce((n, row) => n + row.size, 0))}가 저장돼 있어요. 사람을 누르면
          되돌리기, 내려받기, 삭제를 할 수 있어요.
        </p>
        <p class="note">
          사용을 중지한 사람의 데이터: ${set.keep ? `${set.keep}일 뒤 자동 삭제` : "직접 삭제할 때까지 보관"} ·
          <a href="/settings">설정에서 바꾸기</a>
        </p>
        ${rows.length
          ? html`<div class="wide">
              <table>
                <thead>
                  <tr>
                    <th>구성원</th>
                    <th>상태</th>
                    <th class="n">크기</th>
                    <th class="n">버전</th>
                    <th>마지막 저장</th>
                    <th>자동 삭제</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.slice(0, 500).map(
                    (row) =>
                      html`<tr>
                        <td><a href="/people/${row.member.cell}">${row.member.email}</a></td>
                        <td>${row.member.active ? "사용 중" : "중지됨"}</td>
                        <td class="n">${bytes(row.size)}</td>
                        <td class="n">${row.versions.length}</td>
                        <td>${time(row.versions[0]!.at)}</td>
                        <td>${row.due ? time(row.due) : "–"}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
          : ""}`,
    )
  }

  const settings = async () => {
    const set = await usage.settings()
    return page(
      "설정",
      html`<form method="post" action="/settings">
        <h2>모델 사용 한도</h2>
        <p>
          한도에 닿으면 그 사람의 에이전트는 모델을 더 부르지 못해요. 사람마다 다르게 하려면 구성원 화면에서 바꾸세요.
        </p>
        <div class="two">
          ${field("day", "한 사람, 하루 (달러)", set.day)}${field("month", "한 사람, 한 달 (달러)", set.month)}
        </div>
        ${field("company", "회사 전체, 한 달 (달러)", set.company)}
        <h2>떠난 사람의 데이터</h2>
        ${field(
          "keep",
          "자동으로 삭제하기까지 (일)",
          set.keep,
          "0이면 자동으로 삭제하지 않아요. 이미 중지된 사람에게도 바로 적용돼요.",
        )}
        <button>저장</button>
      </form>`,
    )
  }

  async function act(me: Member, member: Member, name: string, form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "")
    const by = me.email
    if (name === "stop") await care.stop(by, member)
    else if (name === "resume") await care.resume(by, member)
    else if (name === "restart") await care.restart(by, member)
    else if (name === "restore") await care.restore(by, member, text("generation"))
    else if (name === "role") {
      const role = text("role")
      if (role !== "admin" && role !== "member") throw new Refused("다시 시도해 주세요.")
      await members.change(member.email, { role })
      await audit.add("member.role", by, member.email, role === "admin" ? "관리자로" : "구성원으로")
    } else if (name === "limits") {
      const limits = Object.fromEntries(
        (["day", "month"] as const).flatMap((key) => (text(key).trim() ? [[key, amount(text(key))]] : [])),
      )
      await members.change(member.email, { limits })
      await audit.add(
        "limit.member",
        by,
        member.email,
        `하루 ${limits.day === undefined ? "공통" : usd(limits.day)}, 한 달 ${limits.month === undefined ? "공통" : usd(limits.month)}`,
      )
    } else if (name === "delete") {
      if (text("confirm").trim().toLowerCase() !== member.email)
        throw new Refused("이메일이 달라요. 삭제하지 않았어요.")
      await care.wipe(by, member)
    } else if (name === "remove") {
      await care.remove(by, member)
      return to("/people")
    } else if (name === "export")
      return new Response(await care.pack(by, member, text("reason")), {
        headers: {
          "content-type": "application/gzip",
          "content-disposition": `attachment; filename="${member.cell}.tar.gz"`,
          "cache-control": "no-store",
        },
      })
    else return missing()
    return to(`/people/${member.cell}`)
  }

  async function change(me: Member, pathname: string, form: FormData) {
    const [section, cell = "", name = ""] = pathname.split("/").filter(Boolean)
    if (pathname === "/people") return people(String(form.get("find") ?? ""))
    if (pathname === "/people/add") {
      const added = await members.add(String(form.get("emails") ?? ""))
      for (const email of added) await audit.add("member.add", me.email, email)
      return to("/people")
    }
    if (pathname === "/people/answer") {
      const [email, answer] = [String(form.get("email") ?? ""), form.get("answer")]
      if (answer !== "yes" && answer !== "no") throw new Refused("다시 시도해 주세요.")
      await members.answer(email, answer === "yes")
      await audit.add(answer === "yes" ? "member.allow" : "member.decline", me.email, email)
      return to("/people")
    }
    if (pathname === "/settings") {
      const value = (key: string) => amount(String(form.get(key) ?? ""))
      const next = {
        day: value("day"),
        month: value("month"),
        company: value("company"),
        keep: Math.round(value("keep")),
      }
      await usage.change(next)
      await audit.add(
        "limit.all",
        me.email,
        undefined,
        `하루 ${usd(next.day)}, 한 달 ${usd(next.month)}, 회사 ${usd(next.company)}, 보관 ${next.keep ? `${next.keep}일` : "계속"}`,
      )
      return to("/settings")
    }
    const member = section === "people" ? await members.byCell(cell) : undefined
    return member ? act(me, member, name, form) : missing()
  }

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
        return await change(me, url.pathname, await req.formData())
      }
      if (req.method !== "GET") return new Response("method not allowed", { status: 405 })
      if (url.pathname === "/") return await overview()
      if (url.pathname === "/people") return await people("", Number(url.searchParams.get("page")))
      if (url.pathname === "/data") return await data()
      if (url.pathname === "/settings") return await settings()
      if (url.pathname === "/audit")
        return page(
          "기록",
          html`<p>관리자가 한 일과 로그인, 한도 도달이 1년 동안 남아요. 최근 300개를 보여요.</p>
            ${entries(await audit.list(300))}`,
        )
      const member = await members.byCell(/^\/people\/(c[a-f0-9]{16})$/.exec(url.pathname)?.[1] ?? "none")
      return member ? await person(member) : missing()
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

// ── parts ───────────────────────────────────────────────────────────────────

const usd = (value: number) =>
  `$${value.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: value < 0.1 ? 4 : 2,
  })}`
const clock = (at: number) =>
  new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "medium" })
const count = (value: number) => value.toLocaleString("ko-KR")
const bytes = (value: number) =>
  value < 1e6
    ? `${Math.max(1, Math.round(value / 1e3))}KB`
    : value < 1e9
      ? `${(value / 1e6).toFixed(1)}MB`
      : `${(value / 1e9).toFixed(1)}GB`
const stateOf = (member: Member, status?: Status) =>
  !member.active ? "중지됨" : status ? "켜짐" : member.seen ? "꺼짐" : "아직 안 씀"

function amount(text: string) {
  const value = Number(text.trim() || NaN)
  if (!(value >= 0 && value <= 1_000_000)) throw new Refused("0 이상의 숫자를 적어 주세요.")
  return value
}

const field = (name: string, label: string, value?: number, note = "") =>
  html`<label
    >${label}<input name="${name}" inputmode="decimal" autocomplete="off" value="${value ?? ""}" />${note
      ? html`<small>${note}</small>`
      : ""}</label
  >`

const meter = (value: number, most: number) =>
  html`<div class="meter">
    <i style="width:${most > 0 ? Math.min(100, (value / most) * 100).toFixed(1) : 100}%"></i>
  </div>`

const entries = (list: Awaited<ReturnType<Audit["list"]>>) =>
  list.length
    ? html`<div class="log">
        ${list.map(
          (item) =>
            html`<div>
              <small>${time(item.at)}</small
              ><b>${ACTS[item.act]}${item.whom && item.whom !== item.by ? ` · ${item.whom}` : ""}</b
              ><span>${item.by}${item.note ? ` · ${item.note}` : ""}</span>
            </div>`,
        )}
      </div>`
    : html`<p>아직 기록이 없어요.</p>`

/** Every day of this month until today. */
function dayCosts(months: Month[]): [string, Count][] {
  const now = today()
  return Array.from({ length: Number(now.slice(8)) }, (_, i) => {
    const day = `${monthOf(now)}-${String(i + 1).padStart(2, "0")}`
    return [day, sum(months.map((month) => month.days[day] ?? none()))]
  })
}

function chart(days: [string, Count][]) {
  const most = Math.max(...days.map(([, item]) => item.cost))
  if (!most) return html`<p>이번 달에는 아직 비용이 없어요.</p>`
  const name = (day: string) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`
  return html`<figure class="chart">
      <figcaption>가장 많은 날 ${usd(most)}</figcaption>
      <div class="bars">
        ${days.map(
          ([day, item]) =>
            html`<div tabindex="0" aria-label="${name(day)} ${usd(item.cost)}">
              <i style="height:${((item.cost / most) * 100).toFixed(1)}%"></i
              ><span>${name(day)}<b>${usd(item.cost)}</b>${count(item.calls)}번</span>
            </div>`,
        )}
      </div>
      <div class="ends">
        <span>${name(days[0]![0])}</span><span>${days.length > 1 ? name(days.at(-1)![0]) : ""}</span>
      </div>
    </figure>
    <details>
      <summary>표로 보기</summary>
      <div class="wide">
        <table>
          <thead>
            <tr>
              <th>날짜</th>
              <th class="n">비용</th>
              <th class="n">호출</th>
              <th class="n">입력 토큰</th>
              <th class="n">출력 토큰</th>
            </tr>
          </thead>
          <tbody>
            ${days
              .filter(([, item]) => item.calls || item.refused)
              .map(
                ([day, item]) =>
                  html`<tr>
                    <td>${name(day)}</td>
                    <td class="n">${usd(item.cost)}</td>
                    <td class="n">${count(item.calls)}</td>
                    <td class="n">${count(item.input)}</td>
                    <td class="n">${count(item.output)}</td>
                  </tr>`,
              )}
          </tbody>
        </table>
      </div>
    </details>`
}

const STYLE = `
:root{--fill:light-dark(#2a78d6,#3987e5)}
main{max-width:1040px}nav{gap:4px 20px;flex-wrap:wrap;justify-content:flex-start}nav a{padding:6px 0}nav a:last-child{margin-left:auto;font-weight:400}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:0 0 20px}.tiles>div{border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.tiles dt{font-size:14px}.tiles dd{font-size:26px;font-weight:650;line-height:1.3}.tiles small{font-weight:400}
.meter{height:6px;border-radius:3px;background:var(--panel);margin-top:8px;overflow:hidden}.meter i{display:block;height:100%;background:var(--fill)}
.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px}th{font-size:13px;color:var(--soft);text-align:left;font-weight:500}th,td{padding:10px 12px 10px 0;border-bottom:1px solid var(--line);white-space:nowrap}.n{text-align:right;font-variant-numeric:tabular-nums}
.chart{margin:0 0 8px}.chart figcaption,.ends{color:var(--soft);font-size:13px}.bars{display:flex;gap:2px;height:150px;border-bottom:1px solid var(--line);margin-top:8px}
.bars>div{flex:1;max-width:48px;position:relative;display:flex;align-items:flex-end}.bars i{width:100%;background:var(--fill);border-radius:4px 4px 0 0}.bars>div:hover{background:var(--panel)}
.bars span{display:none;position:absolute;bottom:100%;left:0;z-index:1;background:var(--ink);color:var(--bg);border-radius:8px;padding:6px 10px;font-size:13px;white-space:nowrap}.bars span b{display:block}.bars>div:nth-last-child(-n+5):not(:nth-child(-n+5)) span{left:auto;right:0}.bars>div:is(:hover,:focus) span{display:block}
.ends{display:flex;justify-content:space-between}.find{display:flex;gap:8px;margin:16px 0}.find input{flex:1}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0 16px}
button.stop{background:var(--warn);border-color:var(--warn)}.bar [aria-current]{border-color:var(--ink)}summary{padding:9px 0;font-weight:600}nav [aria-current]{text-decoration:underline;text-underline-offset:6px}td a,.note a{color:inherit;text-underline-offset:3px}
@media(max-width:560px){nav a:last-child{margin-left:0}.tiles{grid-template-columns:1fr 1fr}.tiles dd{font-size:21px}}
`
