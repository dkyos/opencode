import { expect, test } from "bun:test"
import type { FormInfo } from "@opencode/client"
import { answerOf } from "../src/forms"

const none = new Set<string>()

test("a typed answer replaces the picked option, and joins the picks of a multiple choice", () => {
  const options = [{ value: "a", label: "A" }]
  const fields = [
    { key: "q0", type: "string", options, custom: true },
    { key: "q1", type: "multiselect", options, custom: true },
  ] as FormInfo["fields"]
  const drafts = { q0: { picked: ["a"], typed: " 직접 " }, q1: { picked: ["a"], typed: "더" } }
  expect(answerOf(fields, drafts, none).answer).toEqual({ q0: "직접", q1: ["a", "더"] })
  expect(answerOf(fields, {}, none).complete).toBe(false)
})

test("hidden fields are neither shown, required nor answered", () => {
  const fields = [
    { key: "use", type: "boolean", required: true },
    { key: "name", type: "string", required: true, when: [{ key: "use", op: "eq", value: true }] },
  ] as FormInfo["fields"]
  const name = { picked: [], typed: "이름" }
  const no = answerOf(fields, { use: { picked: ["false"], typed: "" }, name }, none)
  expect([no.answer, no.complete]).toEqual([{ use: false }, true])
  const yes = answerOf(fields, { use: { picked: ["true"], typed: "" } }, none)
  expect([yes.shown.length, yes.complete]).toEqual([2, false])
})
