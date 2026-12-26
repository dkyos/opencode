import { afterEach, expect, test } from "bun:test"
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose"
import { visible } from "../src/admin"
import { agentCheck, userCheck } from "../src/auth"
import { reachable } from "../src/net"
import { gateway, textOf, upstream } from "./fixture"

const open: { stop: () => unknown }[] = []
afterEach(() => open.splice(0).forEach((item) => item.stop()))

async function signer(alg: string) {
  const { publicKey, privateKey } = await generateKeyPair(alg)
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg, kid: "k" }] })
  const sign = (claims: object, issuer: string, audience: string) =>
    new SignJWT({ ...claims })
      .setProtectedHeader({ alg, kid: "k" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime("5m")
      .sign(privateKey)
  return { keys, sign }
}

test("only the user's own Google sign-in opens the admin service", async () => {
  const { keys, sign } = await signer("ES256")
  const other = await signer("ES256")
  const check = userCheck({ audience: "/admin", emails: ["me@example.com"], keys })
  const as = (token?: string) =>
    check(new Request("http://x", { headers: token ? { "x-goog-iap-jwt-assertion": token } : {} }))
  const iap = "https://cloud.google.com/iap"
  expect(await as(await sign({ email: "me@example.com" }, iap, "/admin"))).toBe("me@example.com")
  expect(await as()).toBeUndefined()
  expect(await as(await sign({ email: "agent-run@p.iam.gserviceaccount.com" }, iap, "/admin"))).toBeUndefined()
  // The chat app gets such a header too, for itself.
  expect(await as(await sign({ email: "me@example.com" }, iap, "/agent"))).toBeUndefined()
  expect(await as(await other.sign({ email: "me@example.com" }, iap, "/admin"))).toBeUndefined()
})

test("only the chat app's account calls tools", async () => {
  const { keys, sign } = await signer("RS256")
  const agent = "agent-run@p.iam.gserviceaccount.com"
  const options = { audience: "https://mcp", emails: [agent], keys }
  const as = (token: string, platform = false) =>
    agentCheck({ ...options, platform })(new Request("http://x", { headers: { authorization: `Bearer ${token}` } }))
  const google = "https://accounts.google.com"
  const good = await sign({ email: agent, email_verified: true }, google, "https://mcp")
  const stripped = `${good.slice(0, good.lastIndexOf("."))}.SIGNATURE_REMOVED_BY_GOOGLE`
  expect(await as(good)).toBe(agent)
  expect(
    await as(await sign({ email: "other@p.iam.gserviceaccount.com", email_verified: true }, google, "https://mcp")),
  ).toBeUndefined()
  expect(await as(await sign({ email: agent, email_verified: true }, google, "https://elsewhere"))).toBeUndefined()
  expect(await as(stripped)).toBeUndefined()
  expect(await as(stripped, true)).toBe(agent)
})

test("without the right caller neither side answers, and the agent's side has no approvals", async () => {
  const nobody = async () => undefined
  const shut = gateway({ user: nobody, agent: nobody })
  const gate = gateway()
  open.push(shut, gate)
  expect((await shut.admin(new Request("http://admin.test/"))).status).toBe(403)
  expect((await shut.press("/connections", { name: "a" })).status).toBe(403)
  for (const path of ["/connections", "/mcp/wiki"]) expect((await fetch(shut.origin + path)).status).toBe(403)
  for (const path of ["/", "/approvals/1", "/connections/wiki/grades"])
    expect((await fetch(gate.origin + path, { method: "POST" })).status).toBe(404)
})

test("another site cannot press a button", async () => {
  const gate = gateway()
  open.push(gate)
  const headers: Record<string, string>[] = [{}, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]
  for (const item of headers)
    expect((await gate.press("/connections", { name: "a", url: "http://localhost/" }, item)).status).toBe(403)
  expect(await gate.connections.list()).toEqual([])
})

test("a record someone else wrote, or moved, is not used", async () => {
  const gate = gateway()
  open.push(gate)
  await gate.store.put("connections", "a", { name: "a" })
  const { sealed } = (await gate.backend.get("connections", "a"))!
  await gate.backend.put("connections", "b", sealed, {})
  await gate.backend.put("connections", "c", Buffer.from("made up, long enough to be one").toString("base64"), {})
  expect(await gate.connections.list()).toEqual([{ name: "a" } as never])
  await expect(gate.connections.get("b")).rejects.toThrow()
})

test("only public https addresses are asked", () => {
  const ok = (url: string) => reachable(new URL(url))
  expect(ok("https://example.com/mcp")).toBe(true)
  for (const url of [
    "http://example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://[::1]",
    "https://metadata.google.internal",
    "https://metadata.google.internal.",
    "https://169.254.169.254",
    "https://2852039166",
    "https://metadata",
    "https://a:b@example.com",
    "javascript:alert(1)",
  ])
    expect([url, ok(url)]).toEqual([url, false])
})

test("hidden characters show in what is approved", () => {
  expect(visible("pay\u202Eabc\u200b")).toBe("pay⟦U+202E⟧abc⟦U+200B⟧")
  expect(visible("줄\n바꿈\t탭")).toBe("줄\n바꿈\t탭")
})

test("the user signs in to a server, and its token is renewed once for all calls", async () => {
  const server = upstream({ oauth: true })
  const gate = gateway()
  open.push(server, gate)
  await gate.press("/connections", { name: "wiki", url: server.url, auth: "oauth" })
  expect(await gate.show("/connections/wiki?refresh=1")).toContain("다시 로그인")

  const page = await (await gate.press("/connections/wiki/login", {})).text()
  const link = new URL(/href="([^"]*authorize[^"]*)"/.exec(page)![1]!.replaceAll("&#38;", "&"))
  expect(link.searchParams.get("redirect_uri")).toBe("http://admin.test/oauth/callback")
  server.challenge = link.searchParams.get("code_challenge")!
  const callback = `/oauth/callback?code=c&state=${link.searchParams.get("state")}`
  const back = await gate.admin(new Request(`http://admin.test${callback}`))
  expect([back.status, back.headers.get("location")]).toEqual([303, "/connections/wiki?refresh=1"])
  // The address works once.
  expect((await gate.admin(new Request(`http://admin.test${callback}`))).status).toBe(400)

  await gate.grade("wiki", { search: "read" })
  const client = await gate.client("wiki")
  await client.listTools()
  server.access = "expired"
  const results = await Promise.all([1, 2, 3].map(() => client.callTool({ name: "search", arguments: {} })))
  expect(results.map(textOf)).toEqual(["did search", "did search", "did search"])
  expect(server.refreshes).toBe(1)

  server.access = "expired"
  server.refresh = "revoked"
  expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toContain("다시 로그인")
}, 20_000)
