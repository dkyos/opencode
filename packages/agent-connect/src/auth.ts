/**
 * Who calls. The two services let in one kind of caller each:
 *
 *   admin   the user, signed in with Google through IAP, whose signed header is checked here again
 *   mcp     the chat app's service account, by the Google ID token it sends
 *
 * The agent's shell can use that account, so nothing on the mcp service decides anything.
 */
import { timingSafeEqual } from "node:crypto"
import { createRemoteJWKSet, decodeJwt, importJWK, jwtVerify, type JWK, type JWTVerifyGetKey } from "jose"

export type Check = (req: Request) => Promise<string | undefined>

const IAP_KEYS = "https://www.gstatic.com/iap/verify/public_key-jwk"
const GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs"

/** With a hub (packages/agent-hub) many people use the gateway, each with connections of their own. */
export function hubChecks(options: { url: string; publicKey: string; serviceKey: string }) {
  const key = importJWK(JSON.parse(options.publicKey) as JWK, "EdDSA")
  const known = new Map<string, { active: boolean; at: number }>()
  const read = async (audience: string, req: Request) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    if (!token) return undefined
    const result = await jwtVerify(token, await key, { issuer: "agent-hub", audience, algorithms: ["EdDSA"] }).catch(() => undefined)
    return result && { email: String(result.payload.email).toLowerCase(), admin: result.payload.role === "admin" }
  }
  return {
    /** The person whose agent calls, by a token the hub made for its cell. */
    agent: (async (req) => (await read("connect", req))?.email) satisfies Check,
    /** Whoever signed in at the hub's pages, which pass on what they ask for here. */
    pages: (async (req) => (await read("connect-pages", req))?.email) satisfies Check,
    /** Whether that is an admin, for the links on the page. */
    admin: async (req: Request) => (await read("connect-pages", req))?.admin === true,
    /** The hub itself. */
    service: (req: Request) => {
      const given = Buffer.from(/^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "")
      const right = Buffer.from(options.serviceKey)
      return given.length === right.length && timingSafeEqual(given, right)
    },
    /** Lets in only those who may use the app now. */
    members:
      (check: Check): Check =>
      async (req) => {
        const email = await check(req)
        if (!email) return undefined
        const last = known.get(email)
        if (last && Date.now() - last.at < 15_000) return last.active ? email : undefined
        const res = await fetch(`${options.url}/members?email=${encodeURIComponent(email)}`, {
          headers: { authorization: `Bearer ${options.serviceKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) throw new Error(`the hub answered ${res.status}`)
        const { active } = (await res.json()) as { active: boolean }
        known.set(email, { active, at: Date.now() })
        return active ? email : undefined
      },
  }
}

export function userCheck(options: { audience: string; /** Left out: whoever IAP lets in. */ emails?: string[]; keys?: JWTVerifyGetKey }): Check {
  const keys = options.keys ?? createRemoteJWKSet(new URL(IAP_KEYS))
  return async (req) => {
    const assertion = req.headers.get("x-goog-iap-jwt-assertion")
    if (!assertion) return undefined
    const result = await jwtVerify(assertion, keys, {
      issuer: "https://cloud.google.com/iap",
      audience: options.audience,
      algorithms: ["ES256"],
    }).catch((err: Error) => void console.warn(`IAP token refused: ${err.message}`))
    const email = String(result?.payload.email ?? "").toLowerCase()
    if (!options.emails) return email || undefined
    return options.emails.includes(email) ? email : undefined
  }
}

/**
 * Cloud Run checks the token itself and takes its signature off before it passes it on, when the service requires a
 * caller with the invoker role. `platform` says that this one does; without it a token with no signature is refused.
 */
export function agentCheck(options: {
  audience: string
  emails: string[]
  platform?: boolean
  keys?: JWTVerifyGetKey
}): Check {
  const keys = options.keys ?? createRemoteJWKSet(new URL(GOOGLE_KEYS))
  return async (req) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    if (!token) return undefined
    const payload = await read(token).catch((err: Error) => void console.warn(`ID token refused: ${err.message}`))
    if (!payload || payload.email_verified !== true) return undefined
    const email = String(payload.email ?? "").toLowerCase()
    return options.emails.includes(email) ? email : undefined
  }

  async function read(token: string) {
    if (options.platform && token.endsWith(".SIGNATURE_REMOVED_BY_GOOGLE")) {
      const payload = decodeJwt(token)
      if (payload.aud !== options.audience) throw new Error("made for another audience")
      if ((payload.exp ?? 0) * 1000 < Date.now()) throw new Error("expired")
      return payload
    }
    const { payload } = await jwtVerify(token, keys, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: options.audience,
      algorithms: ["RS256"],
    })
    return payload
  }
}
