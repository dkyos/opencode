import { html, time, type Html } from "@opencode/agent-connect/page"
import type { Member } from "../members"
import { limitsOf, none, today, total } from "../usage"
import {
  bytes,
  chart,
  clock,
  count,
  dayCosts,
  entries,
  field,
  meter,
  PAGE,
  stateOf,
  table,
  usd,
  type Desk,
} from "./parts"

/** 구성원: who asks to be let in, and everybody who is. */
export async function people({ members, cells, usage, page }: Desk, find = "", number = 1) {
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

/** One person: their use, limits, data and record. */
export async function person({ cells, usage, audit, care, page }: Desk, member: Member) {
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
