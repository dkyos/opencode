import { html } from "@opencode/agent-connect/page"
import { field, type Desk } from "./parts"

/** 설정: the limits of everybody and how long data is kept. */
export async function settings({ usage, page }: Desk) {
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
