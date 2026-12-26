/**
 * What the cells reach of the hub, each with its own key:
 *
 *   /storage/…, /upload/storage/…   its saved state, in the part of the Cloud Storage API that agent-web's state.ts uses;
 *                                   the bucket is the cell's id
 *   POST /token                     a token that tells the connection gateway whose agent calls
 *
 *   POST /models/…                  its calls to the models (relay.ts)
 *   GET /usage                      what its owner spent, and may
 *
 * and the connection gateway, with the service key:
 *
 *   GET /members?email=             whether that person may sign in
 */
import { timingSafeEqual } from "node:crypto"
import type { Keys } from "./keys"
import type { Members } from "./members"
import type { Objects } from "./objects"
import type { Relay } from "./relay"
import { limitsOf, today, total, type Usage } from "./usage"

export const STATE = "agent/state.tar.gz"
const NAMES = new Set([STATE, "agent/owner.json", "agent/handover.json"])
export const MAX_STATE = 1024 ** 3
const nothing = (status: number) => new Response("", { status })

export function createService(options: {
  members: Members
  objects: Objects
  keys: Keys
  serviceKey: string
  relay: Relay
  usage: Usage
}) {
  const { members, objects, keys } = options
  const service = Buffer.from(options.serviceKey)

  async function state(req: Request, url: URL, cell: string) {
    const upload = url.pathname.startsWith("/upload/")
    const [bucket = "", name = ""] = upload
      ? [/^\/upload\/storage\/v1\/b\/([^/]+)\/o$/.exec(url.pathname)?.[1], url.searchParams.get("name") ?? ""]
      : (/^\/storage\/v1\/b\/([^/]+)\/o\/([^/]+)$/.exec(url.pathname)?.slice(1).map(decodeURIComponent) ?? [])
    if (bucket !== cell || !NAMES.has(name)) return nothing(403)
    if (upload && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > MAX_STATE) return nothing(413)
      const generation = await objects.put(
        cell,
        name,
        new Response(req.body),
        url.searchParams.get("ifGenerationMatch") ?? undefined,
      )
      return generation ? Response.json({ generation }) : nothing(412)
    }
    if (upload) return nothing(405)
    if (req.method === "DELETE") {
      objects.remove(cell, name)
      return nothing(204)
    }
    if (req.method !== "GET") return nothing(405)
    const found = objects.find(cell, name)
    if (!found) return nothing(404)
    if (url.searchParams.get("alt") !== "media") return Response.json({ generation: found.generation })
    return new Response(found.file, { headers: { "x-goog-generation": found.generation, "cache-control": "no-store" } })
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const key = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? ""
    if (url.pathname === "/members") {
      const given = Buffer.from(key)
      if (given.length !== service.length || !timingSafeEqual(given, service)) return nothing(403)
      const member = await members.find(url.searchParams.get("email") ?? "")
      return Response.json({ active: Boolean(member?.active) })
    }
    const cell = await members.holder(key)
    if (!cell) return nothing(403)
    if (!/^\/(upload\/)?storage\//.test(url.pathname)) {
      const member = await members.find(cell.owner)
      if (!member?.active) return nothing(403)
      if (url.pathname.startsWith("/models/")) return options.relay(req, url.pathname, member)
      if (url.pathname === "/usage") {
        const spent = await options.usage.read(cell.id)
        const limits = limitsOf(member, await options.usage.settings())
        return Response.json({ day: spent?.days[today()]?.cost ?? 0, month: total(spent).cost, limits })
      }
      if (url.pathname !== "/token" || req.method !== "POST") return nothing(404)
      return new Response(await keys.sign("connect", { email: member.email, role: member.role }, 600))
    }
    return state(req, url, cell.id)
  }
}
