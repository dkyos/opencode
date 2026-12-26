/**
 * What the chat app reaches: every connection as an MCP server of its own at /mcp/<name>, with the tools the user left
 * open. A read runs at once. A write answers with the address of its approval; the client sends the call again once the
 * user went there, and that one waits for the answer.
 */
import { createMcpHandler, inputRequired, Server, type CallToolResult } from "@modelcontextprotocol/server"
import type { Check } from "./auth"
import type { Approval, Approvals } from "./approvals"
import type { Connection, Connections } from "./connections"
import type { Log } from "./log"
import { digest, gradeOf, toolHash, type Tool } from "./policy"

/** For so long a list of tools is good: a changed tool has to be graded again. */
const FRESH = 60_000
const SESSION = "ai.opencode/sessionID"

export function createAgentSide(options: {
  connections: Connections
  approvals: Approvals
  log: Log
  check: Check
  /** Where the user approves. */
  admin: string
}) {
  const { connections, approvals, log } = options
  const known = new Map<string, { url: string; at: number; tools: Promise<Tool[]> }>()

  function toolsOf(connection: Connection) {
    const last = known.get(connection.name)
    if (last && last.url === connection.url && Date.now() - last.at < FRESH) return last.tools
    const tools = connections.tools(connection)
    const entry = { url: connection.url, at: Date.now(), tools }
    known.set(connection.name, entry)
    tools.catch(() => known.get(connection.name) === entry && known.delete(connection.name))
    return tools
  }

  const offered = (connection: Connection, tool: Tool): Tool => {
    const { _meta: _, ...rest } = tool
    if (gradeOf(connection, tool) === "read") return rest as Tool
    return {
      ...(rest as Tool),
      description: `${tool.description ?? ""}\n\nThe user is asked to approve every call before it runs.`.trim(),
      annotations: { ...tool.annotations, readOnlyHint: false },
    }
  }

  async function run(connection: Connection, tool: Tool, args: Record<string, unknown>, about: Partial<Approval>) {
    const started = Date.now()
    const grade = about.id ? "write" : "read"
    const note = (outcome: "ok" | "error" | "unknown", text?: string) =>
      log.add({
        connection: connection.name,
        tool: tool.name,
        grade,
        outcome,
        input: args,
        ms: Date.now() - started,
        by: about.by,
        session: about.session,
        note: text,
      })
    try {
      const result = (await connections.call(connection, tool, args)) as CallToolResult
      await note(result.isError ? "error" : "ok")
      return result
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      await note(about.id ? "unknown" : "error", text)
      throw err
    }
  }

  async function approved(connection: Connection, tool: Tool, item: Approval) {
    const mine = await approvals.move(item.id, "approved", { state: "running" })
    if (!mine) return failure("This approval was used already or ran out.")
    try {
      const result = await run(connection, tool, mine.args, mine)
      await approvals.move(item.id, "running", { state: result.isError ? "failed" : "done", args: {} })
      return result
    } catch (err) {
      const note = err instanceof Error ? err.message : String(err)
      await approvals.move(item.id, "running", { state: "unknown", args: {}, note: note.slice(0, 300) })
      return failure(
        `The call was cut off (${note}). It may or may not have been carried out: look before you try again, and do not repeat it blindly.`,
      )
    }
  }

  const handler = createMcpHandler(
    async (request) => {
      const name = nameIn(request.requestInfo)
      const server = new Server({ name: `connect-${name}`, version: "0.1.0" }, { capabilities: { tools: {} } })
      const current = async () => {
        const connection = await connections.get(name)
        if (!connection || connection.disabled) throw new Error("This connection is gone or switched off.")
        return connection
      }
      server.setRequestHandler("tools/list", async () => {
        const connection = await current()
        // A server that is down or wants a new sign-in keeps its tools: calling one says what is wrong.
        const tools = await toolsOf(connection).catch(async (err) => {
          const seen = await connections.seen(name)
          if (!seen) throw err
          return seen.tools
        })
        return {
          tools: tools
            .filter((tool) => gradeOf(connection, tool) !== "block")
            .map((tool) => offered(connection, tool)) as never,
        }
      })
      server.setRequestHandler("tools/call", async (call, ctx) => {
        try {
          const connection = await current()
          const args = (call.params.arguments ?? {}) as Record<string, unknown>
          const session = (ctx.mcpReq._meta as Record<string, unknown> | undefined)?.[SESSION]
          const about = typeof session === "string" ? { session } : {}
          const tool = (await toolsOf(connection)).find((item) => item.name === call.params.name)
          if (!tool) return failure(`Unknown tool: ${call.params.name}`)
          const grade = gradeOf(connection, tool)
          const entry = { connection: name, tool: tool.name, grade, input: args, ...about }
          if (grade === "block") {
            await log.add({ ...entry, outcome: "blocked" })
            return failure("The user does not allow this tool.")
          }
          if (grade === "read") return await run(connection, tool, args, about)

          const id = ctx.mcpReq.requestState<string>()
          if (!id) {
            const item = await approvals.ask(connection, tool, args, about.session)
            return inputRequired({
              requestState: item.id,
              inputRequests: {
                approval: inputRequired.elicitUrl({
                  message: `${connection.title}: ${tool.title ?? tool.name}`,
                  url: `${options.admin}/approvals/${item.id}`,
                }),
              },
            })
          }
          const asked = await approvals.read(id)
          if (
            !asked ||
            asked.connection !== name ||
            asked.tool.name !== tool.name ||
            asked.toolHash !== toolHash(tool) ||
            asked.argsHash !== digest(args)
          )
            return failure("This approval is for another call.")
          const answer = ctx.mcpReq.inputResponses?.approval as { action?: string } | undefined
          if (answer?.action !== "accept") {
            await approvals.move(id, "waiting", { state: "denied", by: "chat", args: {} })
            await log.add({ ...entry, outcome: "denied", by: "chat" })
            return failure("The user did not approve this call.")
          }
          const item = await approvals.settled(id, ctx.mcpReq.signal)
          // Without a caller there is nobody to give the result to.
          if (ctx.mcpReq.signal.aborted) return failure("Cancelled.")
          if (item?.state === "approved") {
            // The user may have changed the connection while this waited.
            const now = await current()
            if (gradeOf(now, tool) !== "write" || now.url !== asked.url)
              return failure("The user no longer allows this tool.")
            return await approved(now, tool, item)
          }
          if (item?.state === "waiting") {
            await log.add({ ...entry, outcome: "expired" })
            return failure("The user did not answer within 10 minutes. Ask them before you try again.")
          }
          if (item?.state === "denied") {
            await log.add({ ...entry, outcome: "denied", by: item.by })
            return failure("The user denied this call. Do not try it again unless they ask for it.")
          }
          return failure("This approval was used already.")
        } catch (err) {
          return failure(err instanceof Error ? err.message : String(err))
        }
      })
      return server
    },
    // A stream stays alive while the user makes up their mind.
    { responseMode: "sse", onerror: (err) => console.warn(`mcp: ${err.message}`) },
  )

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (!(await options.check(req))) return new Response("forbidden", { status: 403 })
    if (req.method === "GET" && url.pathname === "/connections")
      return Response.json(
        {
          admin: `${options.admin}/connections`,
          connections: (await connections.offered()).map((item) => ({
            name: item.connection.name,
            title: item.connection.title,
            revision: item.revision,
          })),
        },
        { headers: { "cache-control": "no-store" } },
      )
    if (!nameIn(req)) return new Response("not found", { status: 404 })
    return handler.fetch(req)
  }
}

const nameIn = (req?: Request) => /^\/mcp\/([a-z0-9_-]+)$/.exec(new URL(req?.url ?? "http://-").pathname)?.[1] ?? ""

const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] })
