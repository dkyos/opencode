import { afterAll, expect, test } from "bun:test"
import { createAdmin } from "../src/admin"
import { connectPages } from "../src/connect-pages"
import { hub } from "./fixture"

const gateway = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (req) =>
    Response.json(
      {
        path: req.url.slice(req.url.indexOf("/", 8)),
        body: await req.text(),
        headers: Object.fromEntries(req.headers),
      },
      { headers: { "set-cookie": "a=b", "content-security-policy": "default-src 'none'" } },
    ),
})
afterAll(() => void gateway.stop(true))

test("everybody gets their connections and only admins the rest; the gateway hears who asks from the hub alone", async () => {
  const parts = await hub()
  await parts.members.recover(["boss@x.com"])
  await parts.members.add("a@x.com, gone@x.com")
  await parts.members.change("gone@x.com", { active: false })
  const connect = connectPages({ url: `http://127.0.0.1:${gateway.port}`, keys: parts.keys })
  const admin = createAdmin({ ...parts, connect, app: "http://app.test" })
  const go = (email: string, path: string, init: RequestInit = {}) =>
    admin(new Request(`http://admin.test${path}`, { ...init, headers: { "test-user": email, ...init.headers } }))

  const res = await go("a@x.com", "/connections/wiki/grades?x=1", {
    method: "POST",
    body: "tool=save",
    headers: { cookie: "session=secret", authorization: "Bearer forged", "sec-fetch-site": "cross-site" },
  })
  expect(res.headers.get("set-cookie")).toBeNull()
  expect(res.headers.get("content-security-policy")).toBe("default-src 'none'")
  const seen = (await res.json()) as { path: string; body: string; headers: Record<string, string> }
  expect(seen).toMatchObject({ path: "/connections/wiki/grades?x=1", body: "tool=save" })
  // The gateway refuses what another site posts, so it has to hear of it.
  expect(seen.headers["sec-fetch-site"]).toBe("cross-site")
  expect(seen.headers.cookie).toBeUndefined()
  const token = seen.headers.authorization!.slice("Bearer ".length)
  expect(await parts.keys.read("connect-pages", token)).toBe("a@x.com")
  expect(await parts.keys.read("connect", token)).toBeUndefined()

  for (const path of ["/people", "/data", "/audit", "/settings"]) expect((await go("a@x.com", path)).status).toBe(403)
  expect(
    (await go("a@x.com", "/settings", { method: "POST", headers: { "sec-fetch-site": "same-origin" } })).status,
  ).toBe(403)
  expect((await go("a@x.com", "/")).headers.get("location")).toBe("/connections")
  expect((await go("boss@x.com", "/")).status).toBe(200)
  for (const path of ["/connections", "/approvals/x", "/log", "/oauth/callback?code=1"]) {
    expect((await go("a@x.com", path)).status).toBe(200)
    expect((await go("gone@x.com", path)).status).toBe(403)
    expect((await go("nobody@x.com", path)).status).toBe(403)
  }
})
