import { afterAll, expect, test } from "bun:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { hubChecks } from "../src/auth"
import { createSides } from "../src/sides"
import { gateway, upstream } from "./fixture"

const active = new Set(["a@x.com", "b@x.com"])
const hub = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) =>
    req.headers.get("authorization") === "Bearer service"
      ? Response.json({ active: active.has(new URL(req.url).searchParams.get("email")!) })
      : new Response("", { status: 403 }),
})
const server = upstream()
const base = gateway()
afterAll(() => (void hub.stop(true), server.stop(), base.stop()))

test("each person has connections, approvals and a log of their own", async () => {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" })
  const token = (audience: string, email: string) =>
    new SignJWT({ email })
      .setProtectedHeader({ alg: "EdDSA" })
      .setIssuer("agent-hub")
      .setAudience(audience)
      .setExpirationTime("1m")
      .sign(privateKey)
  const checks = hubChecks({
    url: `http://127.0.0.1:${hub.port}`,
    publicKey: JSON.stringify(await exportJWK(publicKey)),
    serviceKey: "service",
  })
  const sides = createSides({ store: base.store, local: true, origin: "http://admin.test", shared: false })
  const admin = sides.admin(checks.members(checks.link))
  const agent = sides.agent(checks.members(checks.agent))
  const visit = async (email: string, path: string, form?: Record<string, string>) =>
    admin(
      new Request(`http://admin.test${path}`, {
        headers: { cookie: `x=1; hub_login=${await token("login", email)}`, "sec-fetch-site": "same-origin" },
        ...(form ? { method: "POST", body: new URLSearchParams(form) } : {}),
      }),
    )
  const listed = async (email: string, audience = "connect") => {
    const res = await agent(
      new Request("http://mcp.test/connections", {
        headers: { authorization: `Bearer ${await token(audience, email)}` },
      }),
    )
    return res.ok
      ? ((await res.json()) as { connections: { name: string }[] }).connections.map((item) => item.name)
      : res.status
  }

  await visit("a@x.com", "/connections", { name: "wiki", url: server.url, auth: "none" })
  await visit("a@x.com", "/connections/wiki?refresh=1")
  expect(await listed("a@x.com")).toEqual(["wiki"])
  expect(await listed("b@x.com")).toEqual([])
  expect((await visit("b@x.com", "/connections/wiki")).status).toBe(404)
  // The same name is free for somebody else, and removing theirs leaves the first alone.
  expect((await visit("b@x.com", "/connections", { name: "wiki", url: server.url, auth: "none" })).status).toBe(303)
  await visit("b@x.com", "/connections/wiki/remove", {})
  expect(await listed("a@x.com")).toEqual(["wiki"])

  // A sign-in is no agent's token, and who was never let in gets nothing.
  expect(await listed("a@x.com", "login")).toBe(403)
  expect(await listed("c@x.com")).toBe(403)
  expect((await visit("c@x.com", "/")).status).toBe(403)
})
