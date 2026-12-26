import { html } from "@opencode/agent-connect/page"
import { limitsOf, none, sum, today, total } from "../usage"
import { chart, dayCosts, meter, PAGE, table, usd, type Desk } from "./parts"

/** 현황: who used it today, what it costs and what needs a look. */
export async function overview({ members, cells, usage, care, page }: Desk) {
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
              ? html`<a class="row" href="/people"><b>사용 신청 ${asking.length}건</b><span>허락을 기다려요</span></a>`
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
