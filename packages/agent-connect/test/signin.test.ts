import { expect, setSystemTime, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose"
import { googleSignIn } from "../src/signin"
import { sealed, sqlite } from "../src/store"

const APP = "https://app.example.com"

async function setup(clientId = "app-client", url = APP) {
  const google = await generateKeyPair("RS256")
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(google.publicKey)), alg: "RS256" }] })
  const login = googleSignIn({ clientId, url, secret: "s", days: 7, keys, store: sealed(sqlite(":memory:"), randomBytes(32)) })
  const go = login.wrap(async (req) => new Response(`hello ${await login.check(req)}`))
  const token = (claims: object, aud = clientId, iss = "https://accounts.google.com", signer = google.privateKey) =>
    new SignJWT({ email: "Me@x.com", email_verified: true, ...claims })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(iss)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(signer)
  /** The value a response sets, as the browser would send it back. */
  const kept = (res: Response) =>
    res.headers
      .getSetCookie()
      .filter((item) => !item.includes("Max-Age=0"))
      .map((item) => item.split(";")[0])
      .join("; ")
  const leave = async (to = "/chat?a=1") => {
    const res = await go(new Request(`${url}/login/google?to=${encodeURIComponent(to)}`))
    const at = new URL(res.headers.get("location")!)
    return { at, nonce: at.searchParams.get("nonce")!, cookie: kept(res), raw: res.headers.getSetCookie()[0]! }
  }
  const back = (idToken: string, cookie: string) =>
    go(new Request(`${url}/login/callback`, { method: "POST", body: new URLSearchParams({ id_token: idToken }), headers: { cookie } }))
  const open = (cookie: string, path = "/") => go(new Request(url + path, { headers: { cookie, "sec-fetch-mode": "navigate" } }))
  return { go, token, leave, back, open, kept }
}

test("who comes back from Google is signed in, and returns to where they were", async () => {
  const { go, leave, back, token, open, kept } = await setup()
  expect((await open("", "/chat")).status).toBe(401)
  expect(await (await open("", "/chat")).text()).toContain("/login/google?to=%2Fchat")
  expect(await (await go(new Request(`${APP}/api/x`))).text()).toBe("sign in first")
  const trip = await leave()
  expect(Object.fromEntries(trip.at.searchParams)).toMatchObject({
    client_id: "app-client",
    redirect_uri: `${APP}/login/callback`,
    response_type: "id_token",
  })
  expect(trip.raw).toContain("HttpOnly; Secure; SameSite=None")
  const res = await back(await token({ nonce: trip.nonce }), trip.cookie)
  expect(res.headers.get("location")).toBe("/chat?a=1")
  expect(res.headers.getSetCookie()[0]).toContain("HttpOnly; Secure; SameSite=Lax")
  expect(await (await open(kept(res))).text()).toBe("hello me@x.com")
})

test("no other statement signs anybody in", async () => {
  const { leave, back, token } = await setup()
  const { nonce, cookie } = await leave()
  const other = (await generateKeyPair("RS256")).privateKey
  const wrong = [
    await token({ nonce: "another" }),
    await token({}),
    await token({ nonce }, "admin-client"),
    await token({ nonce }, "app-client", "https://evil.example.com"),
    await token({ nonce }, "app-client", "https://accounts.google.com", other),
    await token({ nonce, email_verified: false }),
    await token({ nonce, email: undefined }),
    `${btoa('{"alg":"none"}')}.${btoa(JSON.stringify({ email: "me@x.com", email_verified: true, nonce }))}.`,
    "x",
  ]
  for (const item of wrong) {
    const res = await back(item, cookie)
    expect(res.status).toBe(400)
    expect(res.headers.getSetCookie().join()).not.toMatch(/login-[0-9a-f]{8}=[^;]/)
  }
  // Nor a good one in a browser that did not ask for it.
  expect((await back(await token({ nonce }), "")).status).toBe(400)
})

test("a session opens one service only, and cannot be made up", async () => {
  const app = await setup()
  const trip = await app.leave()
  const session = app.kept(await app.back(await app.token({ nonce: trip.nonce }), trip.cookie))
  const admin = await setup("admin-client", "https://admin.example.com")
  const value = session.split("=")[1]!
  const adminName = (await admin.leave()).cookie.split("=")[0]!.replace("-trip", "")
  expect((await admin.open(`${adminName}=${value}`)).status).toBe(401)
  expect((await app.open(`${session}x`)).status).toBe(401)
  expect((await app.open(session.replace(/\.[^.]+$/, "."))).status).toBe(401)
})

test("the way back leads nowhere else", async () => {
  const { leave, back, token } = await setup()
  for (const to of ["https://evil.example.com/", "//evil.example.com", "/\\evil.example.com", "/login/google", "javascript:1", ""]) {
    const { nonce, cookie } = await leave(to)
    expect((await back(await token({ nonce }), cookie)).headers.get("location")).toBe("/")
  }
})

test("only the page itself signs out", async () => {
  const { go } = await setup()
  const out = (site: string) => go(new Request(`${APP}/login/out`, { method: "POST", headers: { "sec-fetch-site": site } }))
  expect((await out("cross-site")).status).toBe(403)
  expect((await out("same-origin")).headers.getSetCookie()[0]).toContain("Max-Age=0")
})

test("signing out ends that sign-in, copies of its cookie and renewed ones included, and no other", async () => {
  const { go, leave, back, token, open, kept } = await setup()
  const signIn = async () => {
    const { nonce, cookie } = await leave()
    return kept(await back(await token({ nonce }), cookie))
  }
  const [laptop, phone] = [await signIn(), await signIn()]
  const start = Date.now()
  try {
    setSystemTime(start + 2 * 24 * 60 * 60_000)
    const renewed = kept(await open(laptop))
    expect(renewed).not.toBe("")
    expect((await open(laptop)).status).toBe(200)
    await go(new Request(`${APP}/login/out`, { method: "POST", headers: { cookie: renewed, "sec-fetch-site": "same-origin" } }))
    expect((await open(renewed)).status).toBe(401)
    expect((await open(laptop)).status).toBe(401)
    expect((await open(phone)).status).toBe(200)
  } finally {
    setSystemTime()
  }
})

test("an answer from Google that is too long is not read to its end", async () => {
  const { go, leave } = await setup()
  const { cookie } = await leave()
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 16 * 1024
      if (sent > 8 * 1024 * 1024) return controller.close()
      controller.enqueue(new Uint8Array(16 * 1024))
    },
  })
  // Sent in pieces, it names no length.
  expect((await go(new Request(`${APP}/login/callback`, { method: "POST", body, headers: { cookie } }))).status).toBe(413)
  expect(sent).toBeLessThan(1024 * 1024)
})

test("who comes back now and then stays signed in, and who does not is asked again", async () => {
  const { leave, back, token, open, kept, go } = await setup()
  const start = Date.now()
  const after = (days: number) => setSystemTime(start + days * 24 * 60 * 60_000)
  try {
    const { nonce, cookie } = await leave()
    const first = kept(await back(await token({ nonce }), cookie))
    after(0.5)
    expect((await open(first)).headers.getSetCookie()).toEqual([])
    after(6)
    expect((await go(new Request(`${APP}/api/x`, { headers: { cookie: first } }))).headers.getSetCookie()).toEqual([])
    const visit = await open(first)
    expect(await visit.clone().text()).toBe("hello me@x.com")
    const second = kept(visit)
    after(12)
    expect((await open(first)).status).toBe(401)
    expect((await open(second)).status).toBe(200)
    after(14)
    expect((await open(second)).status).toBe(401)
  } finally {
    setSystemTime()
  }
})
