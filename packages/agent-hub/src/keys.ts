/**
 * What the hub signs, with a key only it has. Everybody else gets the public half: a cell, whose agent has a shell, can
 * check who calls it but not make a token for another cell.
 */
import { exportJWK, exportPKCS8, generateKeyPair, importJWK, importPKCS8, jwtVerify, SignJWT, type JWK } from "jose"

const ISSUER = "agent-hub"
export type Claims = { email: string; role: string }

export async function createKeys(pkcs8: string) {
  const secret = await importPKCS8(pkcs8, "EdDSA", { extractable: true })
  const { kty, crv, x } = await exportJWK(secret)
  const jwk: JWK = { kty, crv, x }
  const open = await importJWK(jwk, "EdDSA")
  return {
    /** For the environment of the cells and the connection gateway. */
    open: JSON.stringify(jwk),
    sign: (audience: string, claims: Claims, seconds: number) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "EdDSA" })
        .setIssuer(ISSUER)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime(`${seconds}s`)
        .sign(secret),
    /** The email in a token for `audience`. */
    read: (audience: string, token: string) =>
      jwtVerify(token, open, { issuer: ISSUER, audience, algorithms: ["EdDSA"] }).then(
        ({ payload }) => String(payload.email),
        () => undefined,
      ),
  }
}
export type Keys = Awaited<ReturnType<typeof createKeys>>

export const newKey = async () =>
  exportPKCS8((await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true })).privateKey)
