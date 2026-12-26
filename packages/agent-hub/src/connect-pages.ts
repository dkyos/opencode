/**
 * The pages of the connection gateway at the address of the hub's own, so that people sign in once for both. The gateway
 * stays a service apart with the tokens; the hub tells it who asks.
 */
import { NOT_PASSED } from "./front"
import type { Keys } from "./keys"
import type { Member } from "./members"

/** Not what a cell's token is for: with that one an agent could approve its own writes. */
export const AUDIENCE = "connect-pages"

export const isConnectPage = (path: string) => /^\/(connections|approvals|log|oauth)(\/|$)/.test(path)

export function connectPages(options: { url: string; keys: Keys }) {
  return async (req: Request, member: Member) => {
    const from = new URL(req.url)
    const headers = new Headers(req.headers)
    for (const name of NOT_PASSED) headers.delete(name)
    headers.set("host", new URL(options.url).host)
    headers.set(
      "authorization",
      `Bearer ${await options.keys.sign(AUDIENCE, { email: member.email, role: member.role }, 60)}`,
    )
    const res = await fetch(new URL(from.pathname + from.search, options.url), {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      redirect: "manual",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(120_000)]),
      decompress: false,
    })
    const out = new Headers(res.headers)
    for (const name of [...NOT_PASSED, "set-cookie"]) out.delete(name)
    return new Response(res.body, { status: res.status, headers: out })
  }
}
