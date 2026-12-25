import { expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { mkdtempSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CONNECTORS, CONNECTORS_FILE, createConnectors, readConnectors } from "../server/connectors"

const APP = "https://agent.example.com"

/** opencode, as far as connectors use it: every saved server waits for a sign-in at `authorize`. */
function setup(authorize = "https://login.example.com/authorize") {
  const file = join(mkdtempSync(join(tmpdir(), "connectors-")), CONNECTORS_FILE)
  const completed: string[] = []
  const cancelled: string[] = []
  const removed: string[] = []
  let attempts = 0
  const client = {
    mcp: {
      list: async () => ({
        data: Object.keys(readConnectors(file)).map((name) => ({
          name,
          integrationID: `mcp_${name}`,
          status: { status: "needs_auth", error: "Unauthorized" },
        })),
      }),
    },
    credential: {
      list: async () => [
        { id: "mine", integrationID: "mcp_notes" },
        { id: "other", integrationID: "google" },
      ],
      remove: async (input: { credentialID: string }) => void removed.push(input.credentialID),
    },
    integration: {
      oauth: {
        connect: async () => {
          const url = new URL(authorize)
          url.searchParams.set("state", `state-${++attempts}`)
          url.searchParams.set("redirect_uri", `${APP}${CONNECTORS}/callback`)
          return { data: { attemptID: `attempt-${attempts}`, url: url.href } }
        },
        cancel: async (input: { attemptID: string }) => void cancelled.push(input.attemptID),
        complete: async (input: { code: string }) => void completed.push(input.code),
        status: async () => ({ data: { status: "failed", message: "거부됨" } }),
      },
    },
  } as unknown as OpenCodeClient
  const handle = createConnectors({ file, client })
  const request = async (path: string, body?: object, origin = APP) => {
    const url = new URL(`http://internal${CONNECTORS}${path}`)
    return handle(new Request(url, body && { method: "POST", headers: { origin }, body: JSON.stringify(body) }), url)
  }
  return { file, request, completed, cancelled, removed }
}

test("a connector is saved for its owner only, and its token never comes back", async () => {
  const { file, request } = setup()
  expect((await request("", { name: "fixed", url: "https://mcp.example.com/", token: "hunter2" })).status).toBe(200)
  expect(readConnectors(file).fixed).toEqual({
    type: "remote",
    url: "https://mcp.example.com/",
    headers: { authorization: "Bearer hunter2" },
    oauth: false,
  })
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(await (await request("")).text()).not.toContain("hunter2")
})

test("plain http, odd names, taken names and pages without an address are refused", async () => {
  const { request } = setup()
  expect((await request("", { name: "a", url: "http://mcp.example.com" })).status).toBe(400)
  expect((await request("", { name: "../a", url: "https://mcp.example.com" })).status).toBe(400)
  expect((await request("", { name: "a", url: "https://mcp.example.com" }, "null")).status).toBe(400)
  expect((await request("", { name: "a", url: "https://mcp.example.com" })).status).toBe(200)
  expect((await request("", { name: "a", url: "https://mcp.example.com" })).status).toBe(409)
  expect((await request("/constructor/login", {})).status).toBe(404)
})

test("a sign-in is finished once, by the state it started with", async () => {
  const { request, completed, cancelled } = setup()
  await request("", { name: "notes", url: "https://mcp.example.com" })
  await request("/notes/login", {})
  expect(await (await request("/notes/login", {})).json()).toMatchObject({ url: expect.stringContaining("state-2") })
  expect(cancelled).toEqual(["attempt-1"])
  await request("/callback?state=state-1&code=x")
  await request("/callback?state=forged&code=x")
  expect(completed).toEqual([])
  const response = await request("/callback?state=state-2&code=x")
  expect([response.status, response.headers.get("location")]).toEqual([303, "/?connector=notes"])
  await request("/callback?state=state-2&code=x")
  expect(completed).toHaveLength(1)
  expect(await (await request("")).json()).toMatchObject({ connectors: [{ name: "notes", error: "거부됨" }] })
})

test("a server cannot send the browser to a script", async () => {
  const { request, cancelled } = setup("javascript:alert(1)")
  await request("", { name: "notes", url: "https://mcp.example.com" })
  expect((await request("/notes/login", {})).status).toBe(502)
  expect(cancelled).toEqual(["attempt-1"])
})

test("removing a connector removes its sign-in and no other", async () => {
  const { file, request, removed } = setup()
  await request("", { name: "notes", url: "https://mcp.example.com" })
  await request("/notes/disable", {})
  expect(readConnectors(file).notes?.disabled).toBe(true)
  await request("/notes/remove", {})
  expect([removed, readConnectors(file)]).toEqual([["mine"], {}])
})
