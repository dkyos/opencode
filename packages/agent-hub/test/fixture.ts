/** The hub without cells of its own: each one is a server that tells what it was asked. */
import { sealed, sqlite } from "@opencode/agent-connect/store"
import { randomBytes } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAudit } from "../src/audit"
import { createCare } from "../src/care"
import type { Cells } from "../src/cells"
import { createKeys, newKey } from "../src/keys"
import { createMembers } from "../src/members"
import { createObjects } from "../src/objects"
import { createUsage } from "../src/usage"
import { createWakes } from "../src/wakes"

export async function hub() {
  const keys = await createKeys(await newKey())
  const store = sealed(sqlite(":memory:"), randomBytes(32))
  const members = createMembers(store)
  const [usage, audit] = [createUsage(store), createAudit(store)]
  const objects = createObjects(mkdtempSync(join(tmpdir(), "hub-")))
  const servers = new Map<string, ReturnType<typeof serve>>()
  const steps: string[] = []
  const serve = (id: string) =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) =>
        Response.json(
          { cell: id, path: new URL(req.url).pathname, headers: Object.fromEntries(req.headers) },
          { headers: { "set-cookie": "a=b; Domain=example.com", "x-kept": "1" } },
        ),
    })
  const cells: Cells = {
    ready: (id) => servers.get(id) && new URL(`http://127.0.0.1:${servers.get(id)!.port}`),
    async start(id) {
      steps.push(`start ${id}`)
      await members.key(id)
      if (!servers.has(id)) servers.set(id, serve(id))
      return cells.ready(id)!
    },
    async stop(id, then) {
      steps.push(`stop ${id}`)
      await servers.get(id)?.stop(true)
      servers.delete(id)
      await then?.()
    },
    clear: (id) => void steps.push(`clear ${id}`),
    running: async () => [...servers.keys()].map((id) => ({ id, since: Date.now() })),
  }
  const forget = async (email: string) => void steps.push(`forget ${email}`)
  const care = createCare({ members, cells, objects, audit, usage, forget })
  const wakes = createWakes({
    store,
    members,
    keys,
    reach: async (id) => ({ url: await cells.start(id), headers: { "x-pass": "1" } }),
  })
  return {
    wakes,
    url: "http://service.test",
    store,
    usage,
    audit,
    care,
    keys,
    members,
    objects,
    cells,
    steps,
    connect: async (_req: Request, member: { email: string }) => new Response(`connections of ${member.email}`),
    check: async (req: Request) => req.headers.get("test-user") ?? undefined,
  }
}
