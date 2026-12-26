/**
 * Web Push: tells the user's browsers that a reply is ready or that the agent waits for an answer.
 *
 * Messages are encrypted for one browser (RFC 8291) and signed with this deployment's own key (VAPID, RFC 8292), so
 * the push services in between see only when and how much. They carry no conversation text either: a notification is
 * shown on lock screens, and conversations can be private.
 *
 * The key and the subscriptions live in one file in opencode's data directory, which server/state.ts carries across
 * Cloud Run instances.
 */
import type { OpenCodeClient } from "@opencode/client"
import { SignJWT, importJWK, type JWK } from "jose"
import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto"
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"

export const PUSH = "/agent-api/push"

export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }
type Saved = { key: JWK; subscriptions: Subscription[] }
type Message = { session?: string; body: string }

/** One aes128gcm record for `keys`. `salt` and `sender` (a P-256 private key) are random except in the RFC's example. */
export function encrypt(text: string, keys: Subscription["keys"], salt = randomBytes(16), sender?: Buffer) {
  const browser = Buffer.from(keys.p256dh, "base64url")
  const ecdh = createECDH("prime256v1")
  if (sender) ecdh.setPrivateKey(sender)
  else ecdh.generateKeys()
  const own = ecdh.getPublicKey()
  const derive = (secret: Buffer, by: Buffer, info: Buffer | string, length: number) =>
    Buffer.from(hkdfSync("sha256", secret, by, info, length))
  const secret = derive(
    ecdh.computeSecret(browser),
    Buffer.from(keys.auth, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), browser, own]),
    32,
  )
  const cipher = createCipheriv(
    "aes-128-gcm",
    derive(secret, salt, "Content-Encoding: aes128gcm\0", 16),
    derive(secret, salt, "Content-Encoding: nonce\0", 12),
  )
  const size = Buffer.alloc(4)
  size.writeUInt32BE(4096)
  // The trailing 2 marks the last record.
  const sealed = [cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]
  return Buffer.concat([salt, size, Buffer.from([own.length]), own, ...sealed])
}

function parse(value: unknown): Subscription | undefined {
  const input = Object(value) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  const { p256dh, auth } = Object(input.keys) as { p256dh?: unknown; auth?: unknown }
  if (typeof input.endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") return
  if (!URL.canParse(input.endpoint) || new URL(input.endpoint).protocol !== "https:") return
  if (Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(auth, "base64url").length !== 16) return
  return { endpoint: input.endpoint, keys: { p256dh, auth } }
}

export function createPush(options: { file: string; client: OpenCodeClient; send?: typeof fetch; /** Chats that tell about themselves. */ own?: (session: string) => boolean }) {
  const send = options.send ?? fetch
  const saved = load(options.file)

  function save() {
    const part = `${options.file}.part`
    writeFileSync(part, JSON.stringify(saved), { mode: 0o600 })
    chmodSync(part, 0o600)
    renameSync(part, options.file)
  }

  async function deliver(target: Subscription, message: Message) {
    const token = await new SignJWT({ sub: process.env.PUSH_CONTACT ?? "mailto:noreply@example.com" })
      .setProtectedHeader({ alg: "ES256", typ: "JWT" })
      .setAudience(new URL(target.endpoint).origin)
      .setExpirationTime("12h")
      .sign(await importJWK(saved.key, "ES256"))
    const res = await send(target.endpoint, {
      method: "POST",
      headers: {
        authorization: `vapid t=${token}, k=${publicKey(saved.key)}`,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: "3600",
        urgency: "high",
      },
      body: encrypt(JSON.stringify(message), target.keys),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    })
    if (res.ok) return true
    // The browser unsubscribed or was reset.
    if (res.status === 404 || res.status === 410) {
      saved.subscriptions = saved.subscriptions.filter((item) => item.endpoint !== target.endpoint)
      save()
    }
    console.error(`push to ${new URL(target.endpoint).hostname}: HTTP ${res.status}`)
    return false
  }

  async function notify(message: Message, targets = saved.subscriptions) {
    const results = await Promise.all(
      targets.map((target) =>
        deliver(target, message).catch((err) => {
          console.error(`push to ${new URL(target.endpoint).hostname}: ${err instanceof Error ? err.message : err}`)
          return false
        }),
      ),
    )
    return results.filter(Boolean).length
  }

  /** The conversation to open for `sessionID`: a subagent's questions show in its parent's. */
  async function owner(sessionID: string): Promise<string | undefined> {
    // Connected MCP servers ask on behalf of no conversation in particular.
    if (sessionID === "global") return
    const session = await options.client.session.get({ sessionID })
    return session.parentID ? owner(session.parentID) : session.id
  }

  async function finished(sessionID: string, body: string) {
    if (options.own?.(sessionID)) return
    const session = await options.client.session.get({ sessionID })
    if (session.parentID) return
    // Not over yet: subagents report back to it, and queued messages continue it.
    const [children, inbox] = await Promise.all([
      options.client.session.list({ parentID: sessionID, limit: 50, order: "desc" }),
      options.client.session.inbox.list({ sessionID }),
    ])
    const working = children.data.some(({ time }) => time.busy && (!time.idle || time.busy > time.idle))
    if (working || inbox.length) return
    await notify({ session: sessionID, body })
  }

  async function onEvent(event: { type: string; data?: unknown }) {
    if (!saved.subscriptions.length) return
    const data = Object(event.data) as { sessionID?: string; form?: { sessionID: string } }
    const id = data.sessionID ?? data.form?.sessionID
    if (!id) return
    if (event.type === "session.execution.succeeded") return finished(id, "답변이 준비됐어요")
    if (event.type === "session.execution.failed") return finished(id, "답변을 끝내지 못했어요")
    if (event.type === "form.created") return void (await notify({ session: await owner(id), body: "질문에 답해 주세요" }))
    if (event.type === "permission.asked")
      return void (await notify({ session: await owner(id), body: "허용이 필요한 작업이 있어요" }))
  }

  return {
    notify: (message: Message) => notify(message),
    /** Follows the server's events for as long as the process runs. */
    async watch() {
      for (;;) {
        try {
          for await (const event of options.client.event.subscribe())
            void onEvent(event).catch((err) => console.error(`push: ${err instanceof Error ? err.message : err}`))
        } catch {
          // The stream dropped; opencode exiting ends the gateway too.
        }
        await Bun.sleep(1000)
      }
    },
    onEvent,
    async handle(req: Request, url: URL) {
      if (url.pathname === PUSH && req.method === "GET") {
        // Browsers bind their subscription to the key, so it is kept from the first time it is handed out.
        if (!existsSync(options.file)) save()
        return Response.json({ key: publicKey(saved.key) })
      }
      if (req.method !== "POST") return Response.json({ error: "지원하지 않는 요청이에요." }, { status: 405 })
      const target = parse(await req.json().catch(() => undefined))
      if (!target) return Response.json({ error: "알림 정보가 올바르지 않아요." }, { status: 400 })
      const known = saved.subscriptions.some((item) => item.endpoint === target.endpoint)
      if (url.pathname === `${PUSH}/status`) return Response.json({ on: known })
      if (url.pathname === `${PUSH}/test`)
        return (await notify({ body: "알림이 잘 도착했어요" }, known ? [target] : [])) === 1
          ? Response.json({ ok: true })
          : Response.json({ error: "알림을 보내지 못했어요." }, { status: 502 })
      if (url.pathname !== `${PUSH}/on` && url.pathname !== `${PUSH}/off`)
        return Response.json({ error: "없는 주소예요." }, { status: 404 })
      const others = saved.subscriptions.filter((item) => item.endpoint !== target.endpoint)
      const on = url.pathname === `${PUSH}/on`
      // One person's browsers; the bound only keeps a loop from growing the file.
      saved.subscriptions = on ? [...others, target].slice(-20) : others
      save()
      return Response.json({ on })
    },
  }
}

const publicKey = (key: JWK) =>
  Buffer.concat([Buffer.from([4]), Buffer.from(key.x!, "base64url"), Buffer.from(key.y!, "base64url")]).toString("base64url")

function load(file: string): Saved {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Saved
  const ecdh = createECDH("prime256v1")
  const point = ecdh.generateKeys()
  // Leading zeros are part of a JWK's fixed-length numbers.
  const d = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32)
  return {
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
      d: d.toString("base64url"),
    },
    subscriptions: [],
  }
}
