/**
 * Sign-in with Google by a page's own server, for where there is no IAP in front. Google sends the browser back with a
 * signed statement of who it is, so this needs the id of an OAuth client and no secret.
 *
 *   /login            the button; signs out too
 *   /login/google     to Google, with a number that only this browser has
 *   /login/callback   back from it: the statement must be for this client and carry that number
 *
 * Every service needs a client of its own. The app shows pages that agents made, and what these can get out of Google for
 * the app's client must open nothing else.
 */
import { createHash, createHmac, randomBytes } from "node:crypto"
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTVerifyGetKey } from "jose"
import type { Check } from "./auth"
import { html, pageOf, post, to } from "./page"

const GOOGLE = "https://accounts.google.com"
const KEYS = "https://www.googleapis.com/oauth2/v3/certs"
const DAY = 24 * 60 * 60

export function googleSignIn(options: {
  clientId: string
  /** The address of the service. */
  url: string
  /** Something only this service and its likes know. The key of the cookies is made from it. */
  secret: string
  /** For so long it lasts without a visit; each visit starts it anew. */
  days: number
  /** Below the button. */
  note?: string
  /** For tests. */
  authorize?: string
  keys?: JWTVerifyGetKey
}) {
  const origin = new URL(options.url).origin
  const keys = options.keys ?? createRemoteJWKSet(new URL(KEYS))
  const key = createHmac("sha256", options.secret).update(`sign-in ${origin}`).digest()
  // Ports share their cookies on this machine.
  const name = `__Host-login-${createHash("sha256").update(origin).digest("hex").slice(0, 8)}`
  const trip = `${name}-trip`
  const cookie = (req: Request, wanted: string) =>
    (req.headers.get("cookie") ?? "")
      .split("; ")
      .find((item) => item.startsWith(`${wanted}=`))
      ?.slice(wanted.length + 1)
  const set = (res: Response, wanted: string, value: string, seconds: number, site: "Lax" | "None") => {
    res.headers.append("set-cookie", `${wanted}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=${site}`)
    return res
  }
  /** A path of this service, and nothing that leads elsewhere. */
  const inside = (path: string) => {
    if (!path.startsWith("/") || !URL.canParse(path, origin)) return "/"
    const url = new URL(path, origin)
    return url.origin === origin && !url.pathname.startsWith("/login") ? url.pathname + url.search : "/"
  }

  async function read(req: Request) {
    const token = cookie(req, name)
    if (!token) return undefined
    const result = await jwtVerify(token, key, { issuer: origin, audience: "session", algorithms: ["HS256"] }).catch(() => undefined)
    return result && { email: String(result.payload.email), at: result.payload.iat ?? 0 }
  }
  const check: Check = async (req) => (await read(req))?.email

  async function keep(res: Response, email: string) {
    const session = await new SignJWT({ email })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(origin)
      .setAudience("session")
      .setIssuedAt()
      .setExpirationTime(`${options.days * DAY}s`)
      .sign(key)
    return set(res, name, session, options.days * DAY, "Lax")
  }

  const page = (path: string, status: number, email?: string, error = "") =>
    pageOf(
      html`<a href="/">Agent</a>`,
      "로그인",
      html`${error ? html`<p class="error">${error}</p>` : ""}
        <p>${email ? `지금은 ${email} 계정으로 로그인돼 있어요.` : (options.note ?? "Google 계정으로 로그인해 주세요.")}</p>
        <div class="bar">
          <a class="button" href="/login/google?to=${encodeURIComponent(path)}">${email ? "다른 계정으로 로그인" : "Google로 로그인"}</a>
          ${email ? post("/login/out", "로그아웃") : ""}
        </div>`,
      status,
    )

  function leave(url: URL) {
    const nonce = randomBytes(24).toString("base64url")
    const google = new URL(options.authorize ?? `${GOOGLE}/o/oauth2/v2/auth`)
    google.search = new URLSearchParams({
      client_id: options.clientId,
      redirect_uri: `${origin}/login/callback`,
      response_type: "id_token",
      response_mode: "form_post",
      scope: "openid email",
      prompt: "select_account",
      nonce,
    }).toString()
    // Google's answer is posted from its own page, and only a cookie of this kind comes along then.
    return set(to(google.href), trip, `${nonce}.${encodeURIComponent(inside(url.searchParams.get("to") ?? "/"))}`, 600, "None")
  }

  async function back(req: Request) {
    const [nonce = "", path = ""] = (cookie(req, trip) ?? "").split(".", 2).map(decodeURIComponent)
    const again = (error: string) => set(page(inside(path), 400, undefined, error), trip, "", 0, "None")
    if (!nonce) return again("시간이 지났어요. 다시 로그인해 주세요.")
    if (Number(req.headers.get("content-length") ?? 0) > 64 * 1024) return new Response("too large", { status: 413 })
    const token = (await req.formData().catch(() => undefined))?.get("id_token")
    if (typeof token !== "string") return again("로그인을 마치지 못했어요. 다시 시도해 주세요.")
    const result = await jwtVerify(token, keys, {
      issuer: [GOOGLE, "accounts.google.com"],
      audience: options.clientId,
      algorithms: ["RS256"],
    }).catch((err: Error) => void console.warn(`sign-in refused: ${err.message}`))
    const email = String(result?.payload.email ?? "").toLowerCase()
    if (!email || result?.payload.email_verified !== true || result.payload.nonce !== nonce)
      return again("로그인을 확인하지 못했어요. 다시 시도해 주세요.")
    return set(await keep(to(inside(path)), email), trip, "", 0, "None")
  }

  return {
    check,
    /** Answers whoever is not signed in; `handle` gets the others. */
    wrap: (handle: (req: Request) => Promise<Response>) => async (req: Request): Promise<Response> => {
      const url = new URL(req.url)
      if (url.pathname === "/login/google" && req.method === "GET") return leave(url)
      if (url.pathname === "/login/callback" && req.method === "POST") return back(req)
      if (url.pathname === "/login/out" && req.method === "POST") {
        if (req.headers.get("sec-fetch-site") !== "same-origin") return new Response("cross-site request refused", { status: 403 })
        return set(to("/login"), name, "", 0, "Lax")
      }
      const session = await read(req)
      if (url.pathname === "/login") return page("/", 200, session?.email)
      const visit = req.headers.get("sec-fetch-mode") === "navigate"
      if (session) {
        const res = await handle(req)
        // Once a day is enough. What came from a cell has headers that cannot be changed.
        return visit && Date.now() / 1000 - session.at > DAY ? keep(new Response(res.body, res), session.email) : res
      }
      if (visit) return page(inside(url.pathname + url.search), 401)
      return new Response("sign in first", { status: 401 })
    },
  }
}
