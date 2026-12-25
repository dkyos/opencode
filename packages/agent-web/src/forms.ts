import type { FormInfo } from "@opencode/client"

export type Field = FormInfo["fields"][number]
export type InputField = Exclude<Field, { type: "external" }>
type Value = string | number | boolean | string[]
/** What is picked and what is typed are kept apart, so changing one never loses the other. */
export type Draft = { picked: string[]; typed: string }

export const initial = (field: InputField): Draft => {
  const value = field.default
  if (value === undefined) return { picked: [], typed: "" }
  if (Array.isArray(value)) return { picked: value, typed: "" }
  const known = field.type === "boolean" || (field.type === "string" && field.options?.some((o) => o.value === value))
  return known ? { picked: [String(value)], typed: "" } : { picked: [], typed: String(value) }
}

function valueOf(field: InputField, draft: Draft): Value | undefined {
  const typed = draft.typed.trim()
  if (field.type === "multiselect") {
    const all = [...draft.picked, ...(typed ? [typed] : [])]
    return all.length ? all : undefined
  }
  if (field.type === "boolean") return draft.picked.length ? draft.picked[0] === "true" : undefined
  if (field.type === "string") return typed || draft.picked[0]
  return typed && Number.isFinite(Number(typed)) ? Number(typed) : undefined
}

/** The fields to show and the answer so far: a condition on an unanswered or hidden field never holds. */
export function answerOf(fields: readonly Field[], drafts: Record<string, Draft>, opened: ReadonlySet<string>) {
  const answer: Record<string, Value> = {}
  const shown = fields.filter((field) => {
    if (field.type === "external") {
      if (opened.has(field.key)) answer[field.key] = true
      return true
    }
    const active = (field.when ?? []).every((when) => {
      const value = answer[when.key]
      if (value === undefined) return false
      const hit = Array.isArray(value) ? value.includes(String(when.value)) : value === when.value
      return when.op === "eq" ? hit : !hit
    })
    if (!active) return false
    const value = valueOf(field, drafts[field.key] ?? initial(field))
    if (value !== undefined) answer[field.key] = value
    return true
  })
  const missing = shown.some((field) => (field.type === "external" || field.required) && answer[field.key] === undefined)
  return { shown, answer, complete: !missing && Object.keys(answer).length > 0 }
}
