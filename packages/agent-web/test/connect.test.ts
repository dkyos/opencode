import { afterEach, expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CONNECTIONS_FILE, createConnect, readConnections, serversOf } from "../server/connect"
import { CONNECTORS, CONNECTORS_FILE } from "../server/connectors"

const open: (() => unknown)[] = []
afterEach(() => open.splice(0).forEach((stop) => stop()))

function setup() {
  const state = { down: false, authorization: "" as string | null, removed: [] as string[] }
  const gateway = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      state.authorization = req.headers.get("authorization")
      if (state.down) return new Response("", { status: 500 })
      return Response.json({
        admin: "https://connect.example.com",
        connections: [{ name: "openwiki", title: "OpenWiki", revision: "r1" }],
      })
    },
  })
  const dir = mkdtempSync(join(tmpdir(), "connect-"))
  const file = join(dir, CONNECTIONS_FILE)
  const old = join(dir, CONNECTORS_FILE)
  writeFileSync(
    old,
    JSON.stringify({ servers: { notion: { url: "https://n", headers: { Authorization: "Bearer hunter2" } } } }),
  )
  const credentials = [
    { id: "mine", integrationID: "mcp_notes" },
    { id: "other", integrationID: "google" },
  ]
  const client = {
    mcp: { list: async () => ({ data: [{ name: "openwiki", status: { status: "connected" } }] }) },
    credential: {
      list: async () => credentials.filter((item) => !state.removed.includes(item.id)),
      remove: async (input: { credentialID: string }) => void state.removed.push(input.credentialID),
    },
  } as unknown as OpenCodeClient
  const url = `http://127.0.0.1:${gateway.port}`
  const connect = createConnect({ url, file, client })
  open.push(() => gateway.stop(true), connect.stop)
  const request = (path: string, method = "GET") => {
    const at = new URL(`http://internal${CONNECTORS}${path}`)
    return connect.handle(new Request(at, { method }), at)
  }
  return { state, file, old, url, request }
}

test("opencode gets the gateway's connections, without any token", async () => {
  const { state, file, url, request } = setup()
  const text = await (await request("")).text()
  expect(JSON.parse(text)).toMatchObject({
    connectors: [{ name: "openwiki", title: "OpenWiki", status: "connected", saved: false }],
    gateway: { admin: "https://connect.example.com", left: ["notion"] },
  })
  expect(text).not.toContain("hunter2")
  expect(state.authorization).toBe("Bearer local")
  expect(serversOf(url, readConnections(file))).toEqual({
    openwiki: { type: "remote", url: `${url}/mcp/openwiki?revision=r1`, identity: "connect" },
  })
})

test("a gateway that is down keeps the connections", async () => {
  const { state, file, request } = setup()
  await request("")
  state.down = true
  expect(((await (await request("")).json()) as { gateway: { error: string } }).gateway.error).toContain("500")
  expect(readConnections(file)).toHaveLength(1)
})

test("nothing is added here; what is left from before is deleted with its sign-ins", async () => {
  const { state, old, request } = setup()
  expect((await request("", "POST")).status).toBe(403)
  expect(existsSync(old)).toBe(true)
  expect((await request("/forget", "POST")).status).toBe(200)
  expect([existsSync(old), state.removed]).toEqual([false, ["mine"]])
  expect(((await (await request("")).json()) as { gateway: { left: string[] } }).gateway.left).toEqual([])
})
