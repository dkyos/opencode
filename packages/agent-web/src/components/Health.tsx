import { useEffect, useState } from "react"
import { errorText } from "../api"
import { type Draft, type Entry, healthApi, type Kind, type Person, type Records } from "../domains"
import { useProductSearch } from "./Datasets"

const KINDS: Record<Kind, string> = { medicine: "복용약", allergy: "알레르기", condition: "질환", review: "약 후기", note: "메모" }
const SECTIONS: { key: Exclude<keyof Records, "person">; title: string }[] = [
  { key: "medicines", title: "복용 중인 약" },
  { key: "allergies", title: "알레르기" },
  { key: "conditions", title: "질환" },
  { key: "reviews", title: "약 후기" },
  { key: "notes", title: "메모" },
  { key: "past_medicines", title: "전에 먹던 약" },
  { key: "past_conditions", title: "지난 질환" },
]
const DATE = /^(\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?)?$/
const DATE_HINT = "2026-12-25, 2026-12 또는 2026"

const blank: Draft = { kind: "medicine", name: "", seq: "", detail: "", started: "", ended: "" }
const draftOf = (entry: Entry): Draft => ({
  id: entry.id,
  kind: entry.kind,
  name: entry.name,
  seq: entry.seq ?? "",
  detail: entry.detail ?? "",
  started: entry.started ?? "",
  ended: entry.ended ?? "",
})

export function HealthSettings() {
  const [records, setRecords] = useState<Records>()
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState<string>()

  async function run(action: () => Promise<Records>) {
    setError(undefined)
    try {
      setRecords(await action())
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    }
  }
  useEffect(() => void run(healthApi.get), [])

  const save = async (next: Draft) => {
    if (await run(() => healthApi.save(next))) setDraft(undefined)
  }
  const sections = SECTIONS.flatMap(({ key, title }) => (records?.[key].length ? [{ key, title, list: records[key] }] : []))

  return (
    <div className="settings-section">
      <p className="modal-note">약 질문에 답할 때 항상 함께 확인하는 내 기록입니다. 채팅에서 말해도 여기에 저장됩니다.</p>
      {error ? <div className="error-box">{error}</div> : null}
      {records ? <PersonForm key={JSON.stringify(records.person)} person={records.person} onSave={(person) => void run(() => healthApi.person(person))} /> : null}
      {draft && draft.id === undefined ? (
        <RecordForm draft={draft} onSave={save} onCancel={() => setDraft(undefined)} />
      ) : (
        <button className="btn ghost" onClick={() => setDraft(blank)} disabled={!records}>
          + 기록 추가
        </button>
      )}
      {records && sections.length === 0 && !draft ? <p className="page-empty">아직 기록이 없습니다.</p> : null}
      {sections.map((section) => (
        <section key={section.key}>
          <h3>{section.title}</h3>
          <ul className="health-list">
            {section.list.map((entry) =>
              draft?.id === entry.id ? (
                <li key={entry.id}>
                  <RecordForm draft={draft} onSave={save} onCancel={() => setDraft(undefined)} />
                </li>
              ) : (
                <li key={entry.id}>
                  <div className="health-text">
                    <strong>{entry.name}</strong>
                    {entry.detail ? <span>{entry.detail}</span> : null}
                    <Status entry={entry} />
                  </div>
                  <button className="btn ghost" onClick={() => setDraft(draftOf(entry))} aria-label={`${entry.name} 수정`}>
                    수정
                  </button>
                  <button
                    className="btn ghost danger"
                    aria-label={`${entry.name} 삭제`}
                    onClick={() => {
                      if (confirm(`"${entry.name}" 기록을 삭제할까요? 되돌릴 수 없습니다.`)) void run(() => healthApi.remove(entry.id))
                    }}
                  >
                    삭제
                  </button>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      <p className="modal-note">삭제해도 지난 대화에 적힌 내용과 백업(최대 30일)에는 남아 있을 수 있습니다.</p>
    </div>
  )
}

/** Dates, and whether warnings can use the record at all: one without known ingredients is silently useless otherwise. */
function Status({ entry }: { entry: Entry }) {
  const dates = entry.started || entry.ended ? `${entry.started ?? ""} ~ ${entry.ended ?? ""}`.trim() : ""
  const needed = entry.kind === "medicine" || entry.kind === "allergy"
  return (
    <small>
      {[dates, entry.checked_as ? `확인 기준: ${entry.checked_as.join(", ")}` : ""].filter(Boolean).join(" · ")}
      {needed && !entry.checked_as ? <em>⚠️ 성분을 몰라 경고에 쓰이지 못해요. 수정에서 제품을 골라 주세요.</em> : null}
    </small>
  )
}

function PersonForm({ person, onSave }: { person: Person; onSave: (person: { birth?: string; pregnancy?: string }) => void }) {
  const [birth, setBirth] = useState(person.birth ?? "")
  const [pregnancy, setPregnancy] = useState(person.pregnancy ?? "")
  const changed = birth !== (person.birth ?? "") || pregnancy !== (person.pregnancy ?? "")
  return (
    <form
      className="health-form row-form"
      onSubmit={(e) => {
        e.preventDefault()
        // Only what changed: every value sent counts as confirmed today, and "not pregnant" expires.
        onSave({
          ...(birth !== (person.birth ?? "") ? { birth } : {}),
          ...(pregnancy !== (person.pregnancy ?? "") ? { pregnancy } : {}),
        })
      }}
    >
      <label>
        생년월일
        <input value={birth} onChange={(e) => setBirth(e.target.value.trim())} placeholder="1980-01-31" inputMode="numeric" />
      </label>
      <label>
        임신
        <select value={pregnancy} onChange={(e) => setPregnancy(e.target.value)}>
          <option value="">답하지 않음</option>
          <option value="not_applicable">해당 없음</option>
          <option value="not_pregnant">임신 아님 (30일 뒤 다시 확인)</option>
          <option value="pregnant">임신 중</option>
        </select>
      </label>
      <button className="btn primary" disabled={!changed || !DATE.test(birth)}>
        저장
      </button>
    </form>
  )
}

function RecordForm({ draft, onSave, onCancel }: { draft: Draft; onSave: (draft: Draft) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState(draft)
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<Draft>) => setValue((prev) => ({ ...prev, ...patch }))
  const named = value.kind === "medicine" || value.kind === "review" || value.kind === "allergy"
  // Once a product is chosen the name is settled; typing again starts a new search.
  const products = useProductSearch(named && !value.seq ? value.name : "")
  const dated = value.kind === "medicine" || value.kind === "condition"
  const valid = value.name.trim() && DATE.test(value.started) && DATE.test(value.ended)
  return (
    <form
      className="health-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid) return
        setBusy(true)
        void onSave(value).finally(() => setBusy(false))
      }}
    >
      <label>
        종류
        <select value={value.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
          {Object.entries(KINDS).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        이름
        <input value={value.name} autoFocus onChange={(e) => set({ name: e.target.value, seq: "" })} placeholder={named ? "제품 또는 성분 이름" : ""} />
      </label>
      {value.seq ? <small className="picked">✓ 약 데이터의 제품과 연결됨</small> : null}
      {products?.length ? (
        <ul className="product-options" aria-label="약 데이터에서 찾은 제품">
          {products.map((product) => (
            <li key={product.seq}>
              <button type="button" onClick={() => set({ name: product.name, seq: product.seq })}>
                {product.name}
                <small>{[product.company, product.ingredients.join(", ")].filter(Boolean).join(" · ")}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label>
        내용
        <input value={value.detail} onChange={(e) => set({ detail: e.target.value })} placeholder={value.kind === "medicine" ? "예: 아침 1정" : ""} />
      </label>
      {dated ? (
        <div className="row-form">
          <label>
            시작
            <input value={value.started} onChange={(e) => set({ started: e.target.value.trim() })} placeholder="예: 2026-12" />
          </label>
          <label>
            {value.kind === "medicine" ? "마지막 복용일" : "종료"}
            <input value={value.ended} onChange={(e) => set({ ended: e.target.value.trim() })} placeholder="계속이면 비워 두기" />
          </label>
        </div>
      ) : null}
      <div className="modal-actions">
        <span className="edit-hint">{valid || !value.name.trim() ? "" : `날짜는 ${DATE_HINT} 형식으로 적어 주세요`}</span>
        <button type="button" className="btn ghost" onClick={onCancel}>
          취소
        </button>
        <button className="btn primary" disabled={!valid || busy}>
          저장
        </button>
      </div>
    </form>
  )
}
