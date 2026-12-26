/** What the admin's pages are made of. */
import { html, time, type Html } from "@opencode/agent-connect/page"
import { ACTS, type Audit } from "../audit"
import type { Care } from "../care"
import type { Cells, Status } from "../cells"
import { Refused, type Member, type Members } from "../members"
import { limitsOf, monthOf, none, sum, today, total, type Count, type Month, type Settings, type Usage } from "../usage"

/** What every page is given. */
export type Desk = {
  members: Members
  cells: Cells
  usage: Usage
  audit: Audit
  care: Care
  page: (title: string, body: Html, status?: number) => Response
}

/** People in a table at once. */
export const PAGE = 50

export const usd = (value: number) =>
  `$${value.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: value < 0.1 ? 4 : 2,
  })}`
export const clock = (at: number) =>
  new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "medium" })
export const count = (value: number) => value.toLocaleString("ko-KR")
export const bytes = (value: number) =>
  value < 1e6
    ? `${Math.max(1, Math.round(value / 1e3))}KB`
    : value < 1e9
      ? `${(value / 1e6).toFixed(1)}MB`
      : `${(value / 1e9).toFixed(1)}GB`
export const stateOf = (member: Member, status?: Status) =>
  !member.active ? "중지됨" : status ? "켜짐" : member.seen ? "꺼짐" : "아직 안 씀"

export function amount(text: string) {
  const value = Number(text.trim() || NaN)
  if (!(value >= 0 && value <= 1_000_000)) throw new Refused("0 이상의 숫자를 적어 주세요.")
  return value
}

export const field = (name: string, label: string, value?: number, note = "") =>
  html`<label
    >${label}<input name="${name}" inputmode="decimal" autocomplete="off" value="${value ?? ""}" />${note
      ? html`<small>${note}</small>`
      : ""}</label
  >`

export const meter = (value: number, most: number) =>
  html`<div class="meter">
    <i style="width:${most > 0 ? Math.min(100, (value / most) * 100).toFixed(1) : 100}%"></i>
  </div>`

export const entries = (list: Awaited<ReturnType<Audit["list"]>>) =>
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
export function dayCosts(months: Month[]): [string, Count][] {
  const now = today()
  return Array.from({ length: Number(now.slice(8)) }, (_, i) => {
    const day = `${monthOf(now)}-${String(i + 1).padStart(2, "0")}`
    return [day, sum(months.map((month) => month.days[day] ?? none()))]
  })
}

/** People and what they use, each with a link to their page. */
export const table = (list: Member[], month: Map<string, Month>, set: Settings, on: Map<string, Status>) =>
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

export function chart(days: [string, Count][]) {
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

export const STYLE = `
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
