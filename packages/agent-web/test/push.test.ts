import { afterEach, expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPush, encrypt, PUSH } from "../server/push"

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true })))

test("encrypts the example of RFC 8291 byte for byte", () => {
  const sealed = encrypt(
    "When I grow up, I want to be a watermelon",
    {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
    Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
    Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"),
  )
  expect(sealed.toString("base64url")).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  )
})

/** A browser: its subscription, and how it reads what the push service hands it. */
function browser(endpoint: string) {
  const ecdh = createECDH("prime256v1")
  const own = ecdh.generateKeys()
  const auth = randomBytes(16)
  return {
    subscription: { endpoint, keys: { p256dh: own.toString("base64url"), auth: auth.toString("base64url") } },
    read(body: Buffer) {
      const salt = body.subarray(0, 16)
      const sender = body.subarray(21, 86)
      const derive = (secret: Buffer, by: Buffer, info: Buffer, length: number) =>
        Buffer.from(hkdfSync("sha256", secret, by, info, length))
      const secret = derive(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), own, sender]), 32)
      const decipher = createDecipheriv(
        "aes-128-gcm",
        derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
        derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
      )
      decipher.setAuthTag(body.subarray(-16))
      const text = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()])
      return JSON.parse(text.subarray(0, -1).toString()) as unknown
    },
  }
}

type Child = { time: { busy?: number; idle?: number } }
function setup(state: { children?: Child[]; inbox?: object[]; status?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "push-"))
  dirs.push(dir)
  const file = join(dir, "push.json")
  const sent: { url: string; headers: Record<string, string>; body: Buffer }[] = []
  const client = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID: sessionID === "child" ? "main" : undefined }),
      list: async () => ({ data: state.children ?? [] }),
      inbox: { list: async () => state.inbox ?? [] },
    },
  } as unknown as OpenCodeClient
  const send = (async (url: string, init: { headers: Record<string, string>; body: Buffer }) => {
    sent.push({ url, headers: init.headers, body: init.body })
    return new Response(null, { status: state.status ?? 201 })
  }) as unknown as typeof fetch
  const push = createPush({ file, client, send })
  const call = async (path: string, body?: unknown) => {
    const url = new URL(`http://local${PUSH}${path}`)
    const res = await push.handle(new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : undefined), url)
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  return { push, call, sent, file, client }
}

test("a finished conversation reaches the browser, without any conversation text", async () => {
  const { push, call, sent, file } = setup()
  const phone = browser("https://push.example/one")
  await call("/on", phone.subscription)
  await push.onEvent({ type: "session.execution.succeeded", data: { sessionID: "main" } })
  expect(sent).toHaveLength(1)
  expect(sent[0]!.url).toBe("https://push.example/one")
  expect(phone.read(sent[0]!.body)).toEqual({ session: "main", body: "답변이 준비됐어요" })
  expect(statSync(file).mode & 0o777).toBe(0o600)
})

test("the key stays the same after a restart", async () => {
  const first = setup()
  const { body } = await first.call("")
  const url = new URL(`http://local${PUSH}`)
  const again = await createPush({ file: first.file, client: first.client }).handle(new Request(url), url)
  expect(await again.json()).toEqual(body)
})

test("stays quiet while subagents work, messages wait, or a subagent finishes", async () => {
  for (const state of [{ children: [{ time: { busy: 2, idle: 1 } }] }, { inbox: [{}] }]) {
    const { push, call, sent } = setup(state)
    await call("/on", browser("https://push.example/one").subscription)
    await push.onEvent({ type: "session.execution.succeeded", data: { sessionID: "main" } })
    expect(sent).toHaveLength(0)
  }
  const { push, call, sent } = setup()
  await call("/on", browser("https://push.example/one").subscription)
  await push.onEvent({ type: "session.execution.succeeded", data: { sessionID: "child" } })
  expect(sent).toHaveLength(0)
})

test("a subagent's permission request opens its parent conversation", async () => {
  const { push, call, sent } = setup()
  const phone = browser("https://push.example/one")
  await call("/on", phone.subscription)
  await push.onEvent({ type: "permission.asked", data: { sessionID: "child" } })
  expect(phone.read(sent[0]!.body)).toMatchObject({ session: "main" })
})

test("forgets a browser that is gone and refuses anything that is not a subscription", async () => {
  const { push, call } = setup({ status: 410 })
  const { subscription } = browser("https://push.example/one")
  await call("/on", subscription)
  expect((await call("/status", subscription)).body).toEqual({ on: true })
  await push.onEvent({ type: "session.execution.failed", data: { sessionID: "main" } })
  expect((await call("/status", subscription)).body).toEqual({ on: false })
  expect((await call("/on", { ...subscription, endpoint: "http://127.0.0.1/" })).status).toBe(400)
  expect((await call("/on", { endpoint: subscription.endpoint, keys: { p256dh: "x", auth: "y" } })).status).toBe(400)
})

test("a question without a conversation is still announced", async () => {
  const { push, call, sent } = setup()
  const phone = browser("https://push.example/one")
  await call("/on", phone.subscription)
  await push.onEvent({ type: "form.created", data: { form: { sessionID: "global" } } })
  expect(phone.read(sent[0]!.body)).toEqual({ body: "질문에 답해 주세요" })
})
