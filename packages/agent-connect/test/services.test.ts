import { afterEach, expect, test } from "bun:test"
import { lasting, servicesOf, type Service } from "../src/services"
import { gateway, textOf, upstream } from "./fixture"

const open: { stop: () => unknown }[] = []
afterEach(() => open.splice(0).forEach((item) => item.stop()))

const APP = { id: "the-app", secret: "the-secret" }

/** A service as Google's, on this machine. */
function start(change: Partial<Service> = {}) {
  const server = upstream({ oauth: true, app: APP })
  const origin = new URL(server.url).origin
  const service: Service = {
    id: "drive",
    title: "드라이브",
    about: "파일",
    url: server.url,
    signIn: new URL(origin).host,
    scope: "read",
    readOnly: true,
    reads: ["search", "save"],
    client: { client_id: APP.id, client_secret: APP.secret, issuer: origin },
    missing: false,
    ...change,
  }
  const gate = gateway({ services: [service] })
  open.push(server, gate)
  const connect = () => gate.press("/connections", { service: "drive" })
  const comeBack = async (link: URL) => {
    server.challenge = link.searchParams.get("code_challenge")!
    return gate.admin(new Request(`http://admin.test/oauth/callback?code=c&state=${link.searchParams.get("state")}`))
  }
  return { server, gate, connect, comeBack }
}
const leadsTo = (res: Response) => new URL(res.headers.get("refresh")!.slice("0;url=".length))

test("one click leads to the sign-in, and its known reads work right after it", async () => {
  const { server, gate, connect, comeBack } = start()
  expect(await gate.show("/connections")).toContain('name="service" value="drive"')
  const link = leadsTo(await connect())
  expect(link.pathname).toBe("/authorize")
  expect(link.searchParams.get("client_id")).toBe(APP.id)
  // Not all the server has, which is what it would be without a word.
  expect(link.searchParams.get("scope")).toBe("read")
  expect(await gate.show("/connections")).toContain("로그인 필요")

  expect((await comeBack(link)).headers.get("location")).toBe("/connections/drive?refresh=1")
  const home = await gate.show("/connections")
  expect(home).not.toContain("로그인 필요")
  expect(home).not.toContain('value="drive"')
  // `save` is on the list by mistake: the server does not call it a read, so it waits for the user.
  expect(Object.keys((await gate.connections.get("drive"))!.tools)).toEqual(["search"])
  const client = await gate.client("drive")
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["search"])
  expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toBe("did search")
})

test("the sign-in lasts, and the operator's app is in nobody's record", async () => {
  const { server, gate, connect, comeBack } = start()
  await comeBack(leadsTo(await connect()))
  const client = await gate.client("drive")
  // Google sends no new refresh token along; the old one is used again.
  for (const _ of [1, 2]) {
    server.access = "expired"
    expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toBe("did search")
  }
  expect(server.refreshes).toBe(2)
  expect(JSON.stringify(await gate.store.get("secrets", "drive"))).not.toContain(APP.secret)
})

test("the operator's app goes to its own issuer only", async () => {
  const { server, gate, connect } = start({
    client: { client_id: APP.id, client_secret: APP.secret, issuer: "https://accounts.google.com" },
  })
  const res = await connect()
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(res.headers.get("refresh")).toBeNull()
  expect(server.forms).toEqual([])
  expect(JSON.stringify(await gate.store.get("secrets", "drive"))).not.toContain(APP.secret)
})

test("where the service is not known to sign people in, they see the address first", async () => {
  const { connect } = start({ signIn: "accounts.google.com" })
  const res = await connect()
  expect(res.headers.get("refresh")).toBeNull()
  expect(await res.text()).toContain("아는 주소인지 확인하세요")
})

test("signing in again keeps what the user decided", async () => {
  const { server, gate, connect, comeBack } = start()
  await comeBack(leadsTo(await connect()))
  await gate.grade("drive", { search: "block" })
  await comeBack(leadsTo(await gate.press("/connections/drive/login", {})))
  expect((await gate.connections.get("drive"))!.tools.search!.grade).toBe("block")

  await gate.grade("drive", { search: "read" })
  server.tools[0] = { ...server.tools[0]!, description: "now something else" }
  await comeBack(leadsTo(await gate.press("/connections/drive/login", {})))
  expect(await gate.show("/connections/drive")).toContain("확정 필요")
  expect((await (await gate.client("drive")).listTools()).tools).toEqual([])
})

test("a service without its app cannot be connected, and no name is taken over", async () => {
  const { gate, connect } = start({ missing: true, client: undefined })
  const home = await gate.show("/connections")
  expect(home).toContain("관리자가 앱을 등록하면")
  expect(home).not.toContain('value="drive"')
  expect((await connect()).status).toBe(400)

  const other = start()
  await other.gate.connections.add({ name: "drive", url: "http://127.0.0.1:9/mcp" })
  expect((await other.connect()).status).toBe(400)
  expect((await other.gate.press("/connections", { service: "nothing" })).status).toBe(400)
})

test("a scope named by hand is what is asked for", async () => {
  const server = upstream({ oauth: true, app: APP })
  const gate = gateway()
  open.push(server, gate)
  await gate.press("/connections", {
    name: "mine",
    url: server.url,
    auth: "oauth",
    clientID: APP.id,
    clientSecret: APP.secret,
    scope: "read",
  })
  expect((await gate.connections.login("mine", "http://admin.test/oauth/callback")).searchParams.get("scope")).toBe("read")
})

test("Google is asked for a sign-in that lasts, and to read only", () => {
  const asked = lasting(new URL("https://accounts.google.com/o/oauth2/v2/auth?scope=x&prompt=none"))
  expect([...asked.searchParams]).toEqual([["scope", "x"], ["prompt", "consent"], ["access_type", "offline"]])
  expect(lasting(new URL("https://mcp.notion.com/authorize?a=b")).href).toBe("https://mcp.notion.com/authorize?a=b")

  const list = servicesOf({ google: APP, openwiki: "https://wiki.example.com/mcp" })
  expect(list.map((item) => item.id)).toEqual(["google-calendar", "google-drive", "notion", "linear", "atlassian", "openwiki"])
  for (const item of list.filter((item) => item.client)) {
    expect(item.readOnly).toBe(true)
    expect(item.scope!.split(" ").every((scope) => /\.(readonly|freebusy)$/.test(scope))).toBe(true)
  }
  const bare = servicesOf({})
  expect(bare.filter((item) => item.missing).map((item) => item.id)).toEqual(["google-calendar", "google-drive"])
  expect(bare.some((item) => item.id === "openwiki")).toBe(false)
})
