import { html, time } from "@opencode/agent-connect/page"
import { bytes, type Desk } from "./parts"

/** 데이터: what is saved of whom. */
export async function data({ members, usage, care, page }: Desk) {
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
