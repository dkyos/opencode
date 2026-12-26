/**
 * Who calls. The two services let in one kind of caller each:
 *
 *   admin   the user, signed in with Google through IAP, whose signed header is checked here again
 *   mcp     the chat app's service account, by the Google ID token it sends
 *
 * The agent's shell can use that account, so nothing on the mcp service decides anything.
 */
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose"

export type Check = (req: Request) => Promise<string | undefined>

const IAP_KEYS = "https://www.gstatic.com/iap/verify/public_key-jwk"
const GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs"

export function userCheck(options: { audience: string; emails: string[]; keys?: JWTVerifyGetKey }): Check {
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
