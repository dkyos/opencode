/** What a tool may do without asking. Nothing here trusts what the tool's server says about it. */
import { createHash } from "node:crypto"

export type Grade = "read" | "write" | "block"
export type Tool = {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; [key: string]: unknown }
  [key: string]: unknown
}
/** The user's decision on a tool, for the tool as it was then. */
export type Graded = { grade: Grade; hash: string }
export type Rules = {
  /** Nothing that writes may run, whatever a tool is graded. */
  readOnly: boolean
  /** Reaches a brokerage account: read-only for good, and order tools stay blocked. */
  broker: boolean
  tools: Record<string, Graded>
}

/** Key order is up to the server and must not make a tool look changed. */
export const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  ) ?? "null"

export const digest = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex")

/** Changes with everything that tells the model or the user what the tool does. */
export const toolHash = (tool: Tool) =>
  digest([tool.name, tool.title, tool.description, tool.inputSchema, tool.annotations])

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9가-힣]+/)
    .filter(Boolean)
const REMOVES = /^(delete|remove|trash|destroy|drop|purge|erase|wipe|삭제|제거)$/
const ORDERS = /^(orders?|buy|sell|trades?|amend|cancel|reserve|submit|place|execute)$|주문|매수|매도|정정|취소/
const CHANGES =
  /^(add|append|approve|archive|assign|change|close|create|edit|grant|import|insert|invite|merge|modify|move|pay|post|publish|push|put|rename|replace|reply|revoke|run|send|set|share|transfer|update|upload|withdraw|write)$|이체|송금|출금|전송|등록|수정|변경/
const LOOKS = /^(get|list|read|search|fetch|query|find|inquire|show|check)$|조회|검색/

/** A first guess for the user to confirm. A server that says "only reads" is not believed when the name says otherwise. */
export function suggest(tool: Tool): Grade {
  const all = words(tool.name)
  if (tool.annotations?.destructiveHint === true || all.some((word) => REMOVES.test(word))) return "block"
  const changes = !LOOKS.test(all[0] ?? "") && all.some((word) => CHANGES.test(word) || ORDERS.test(word))
  return tool.annotations?.readOnlyHint === true && !changes ? "read" : "write"
}

/** An order at a brokerage, which never goes through here. Looking orders up is no order. */
export function isOrder(tool: Tool) {
  const [first = "", ...rest] = words(tool.name)
  return !LOOKS.test(first) && !/조회$/.test(tool.name) && [first, ...rest].some((word) => ORDERS.test(word))
}

/** The names and addresses of brokerages this is likely used with; the user can mark any other. */
export const isBroker = (text: string) => /toss|koreainvestment|\bkis\b|namuh|nhqv|kiwoom|증권/i.test(text)

/** Whether the user graded the tool as it is now. */
export const confirmed = (rules: Rules, tool: Tool) =>
  Object.hasOwn(rules.tools, tool.name) && rules.tools[tool.name]!.hash === toolHash(tool)

export function gradeOf(rules: Rules, tool: Tool): Grade {
  if (rules.broker && isOrder(tool)) return "block"
  const guess = suggest(tool) === "block" ? "block" : "write"
  const grade = confirmed(rules, tool) ? rules.tools[tool.name]!.grade : guess
  return grade === "write" && (rules.readOnly || rules.broker) ? "block" : grade
}
