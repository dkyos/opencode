/** Requests to the servers the user connected. What they answer with names further addresses, so all of them are checked. */
import { isIP } from "node:net"

/** https to a public name. `local` also lets this machine through, for development. */
export function reachable(url: URL, local = false) {
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (local && ["localhost", "127.0.0.1", "::1"].includes(host)) return ["http:", "https:"].includes(url.protocol)
  if (url.protocol !== "https:" || url.username || url.password) return false
  return isIP(host) === 0 && host.includes(".") && !/\.(internal|local|localhost)$/.test(host.replace(/\.$/, ""))
}

export function guarded(local = false): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = new URL(input)
    if (!reachable(url, local)) throw new Error(`address not allowed: ${url.origin}`)
    const res = await fetch(url, { ...init, redirect: "manual" })
    if (res.status >= 300 && res.status < 400 && res.status !== 304)
      throw new Error(`${url.host} sent the request on to another address`)
    return res
  }
}
