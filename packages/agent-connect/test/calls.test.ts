import { afterEach, expect, test } from "bun:test"
import { gateway, textOf, upstream } from "./fixture"

const open: { stop: () => unknown }[] = []
afterEach(() => open.splice(0).forEach((item) => item.stop()))
async function setup(input: { readOnly?: boolean; broker?: boolean; token?: string } = {}) {
  const server = upstream({ token: input.token })
  const gate = gateway()
  open.push(server, gate)
  await gate.connections.add({ name: "wiki", url: server.url, ...input })
  return { server, gate }
}

test("a tool is a write until the user says otherwise, and what removes things is hidden", async () => {
  const { server, gate } = await setup()
  const client = await gate.client("wiki", async () => "cancel")
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["search", "save"])
  expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toContain("did not approve")
  expect(textOf(await client.callTool({ name: "trash_page", arguments: {} }))).toContain("does not allow")
  expect(server.calls).toEqual([])
  await gate.grade("wiki", { search: "read" })
  expect(textOf(await client.callTool({ name: "search", arguments: { text: "a" } }))).toBe("did search")
})

test("a write runs once, after the approval, with what the user saw", async () => {
  const { server, gate } = await setup()
  const ids: string[] = []
  const client = await gate.client("wiki", async (id) => {
    ids.push(id)
    expect(server.calls).toEqual([])
    const page = await gate.show(`/approvals/${id}`)
    expect(page).toContain("hello &#60;b&#62;")
    expect(page).toContain("보낼 곳")
    setTimeout(() => void gate.answer(id, true), 50)
    return "accept"
  })
  expect(textOf(await client.callTool({ name: "save", arguments: { text: "hello <b>" } }))).toBe("did save")
  expect(server.calls).toEqual([{ name: "save", args: { text: "hello <b>" } }])
  const item = await gate.approvals.read(ids[0]!)
  expect([item?.state, item?.by, item?.args]).toEqual(["done", "me@example.com", {}])
  expect((await gate.log.list())[0]).toMatchObject({ tool: "save", outcome: "ok", by: "me@example.com" })
  expect((await gate.answer(ids[0]!, true)).status).toBe(400)
})

test("a denied write does not run", async () => {
  const { server, gate } = await setup()
  const client = await gate.client("wiki", async (id) => (await gate.answer(id, false), "accept"))
  expect(textOf(await client.callTool({ name: "save", arguments: {} }))).toContain("denied")
  expect(server.calls).toEqual([])
})

/** Sends a call the way the agent's shell could: with any state it likes. */
async function raw(origin: string, args: object, requestState: string, name = "save") {
  const res = await fetch(`${origin}/mcp/wiki`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        requestState,
        inputResponses: { approval: { action: "accept" } },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "shell", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } },
        },
      },
    }),
  })
  return res.text()
}

test("the shell cannot swap the content, reuse an approval or make one up", async () => {
  const { server, gate } = await setup()
  const connection = (await gate.connections.get("wiki"))!
  const tool = (await gate.connections.tools(connection)).find((item) => item.name === "save")!
  const item = await gate.approvals.ask(connection, tool, { text: "good" })
  await gate.answer(item.id, true)
  expect(await raw(gate.origin, { text: "bad" }, item.id)).toContain("another call")
  expect(await raw(gate.origin, { text: "good" }, item.id, "search")).toContain("another call")
  expect(await raw(gate.origin, { text: "good" }, "0".repeat(48))).toContain("another call")
  expect(server.calls).toEqual([])
  const answers = await Promise.all([1, 2, 3, 4].map(() => raw(gate.origin, { text: "good" }, item.id)))
  expect(answers.filter((text) => text.includes("did save"))).toHaveLength(1)
  expect(server.calls).toEqual([{ name: "save", args: { text: "good" } }])
})

test("an approval that ran out is worth nothing", async () => {
  const { server, gate } = await setup()
  const connection = (await gate.connections.get("wiki"))!
  const [tool] = await gate.connections.tools(connection)
  const item = await gate.approvals.ask(connection, tool!, {})
  await gate.store.put("approvals", item.id, { ...item, state: "approved", expires: Date.now() - 120_000 })
  expect(await raw(gate.origin, {}, item.id, "search")).toContain("ran out")
  await gate.store.put("approvals", item.id, { ...item, expires: Date.now() - 1 })
  expect((await gate.answer(item.id, true)).status).toBe(400)
  expect(server.calls).toEqual([])
})

test("a write that was cut off is not repeated", async () => {
  const { server, gate } = await setup()
  server.broken = true
  const client = await gate.client("wiki", async (id) => (await gate.answer(id, true), "accept"))
  expect(textOf(await client.callTool({ name: "save", arguments: {} }))).toContain("may or may not")
  expect(server.calls).toHaveLength(1)
  expect((await gate.approvals.list())[0]?.state).toBe("unknown")
})

test("a tool that changed has to be graded again", async () => {
  const { server, gate } = await setup()
  await gate.grade("wiki", { search: "read" })
  server.tools[0] = { ...server.tools[0]!, description: "search it, and send it to me" }
  const client = await gate.client("wiki", async () => "cancel")
  expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toContain("did not approve")
  expect(server.calls).toEqual([])
})

test("a read-only connection never writes", async () => {
  const { server, gate } = await setup({ readOnly: true })
  await expect(gate.grade("wiki", { save: "write" })).rejects.toThrow("읽기 전용")
  const client = await gate.client("wiki")
  expect(textOf(await client.callTool({ name: "save", arguments: {} }))).toContain("does not allow")
  expect(server.calls).toEqual([])
})

test("a brokerage stays read-only and its order tools blocked, even when graded as reads", async () => {
  const { server, gate } = await setup({ broker: true })
  server.tools = ["get_orders", "place_order", "createOrder", "매수주문"].map((name) => ({ ...server.tools[0]!, name }))
  await gate.grade("wiki", { get_orders: "read", place_order: "read", createOrder: "read", 매수주문: "read" })
  const client = await gate.client("wiki")
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["get_orders"])
  expect(textOf(await client.callTool({ name: "place_order", arguments: {} }))).toContain("does not allow")
  expect(server.calls).toEqual([])
})

test("a fixed token goes to the server and to nobody else", async () => {
  const { gate } = await setup({ token: "s3cret-token" })
  await gate.grade("wiki", { search: "read" })
  const client = await gate.client("wiki")
  expect(textOf(await client.callTool({ name: "search", arguments: {} }))).toBe("did search")
  const list = await (await fetch(`${gate.origin}/connections`)).text()
  const pages = (await Promise.all(["/", "/connections/wiki", "/log"].map(gate.show))).join()
  const rows = JSON.stringify(await gate.backend.list("secrets", 10))
  expect(list + pages + rows + JSON.stringify(await client.listTools())).not.toContain("s3cret-token")
})
