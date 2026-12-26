import { expect, test } from "bun:test"
import { SECURITY_HEADERS, unwanted } from "../server/guard"

const ask = (method: string, headers: Record<string, string> = {}) => unwanted(new Request("http://x/agent-api/memory", { method, headers }))

test("only the app's own fetch writes", () => {
  expect(ask("POST", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" })).toBe(false)
  expect(ask("DELETE", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin" })).toBe(false)
  for (const site of ["cross-site", "same-site"]) expect(ask("POST", { "sec-fetch-site": site, "sec-fetch-mode": "cors" })).toBe(true)
  // A form that a page sends by itself, also this one.
  expect(ask("POST", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate" })).toBe(true)
  // What is no browser says nothing: the hub that wakes the app.
  expect(ask("POST")).toBe(false)
})

test("opening pages stays possible from anywhere", () => {
  expect(ask("GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" })).toBe(false)
})

test("the page may send no forms", () => {
  expect(SECURITY_HEADERS["content-security-policy"]).toContain("form-action 'none'")
})
