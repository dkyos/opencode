/**
 * Projects, after Claude's: a name and description, instructions, and knowledge files, with their own chats.
 *
 * Each project is a folder under <workspace>/projects/<id>/ and its chats are opencode sessions whose working
 * directory is that folder. The agent reads the folder's AGENTS.md as instructions, so the gateway rewrites it from
 * project.json whenever the instructions or the knowledge files change. Knowledge files live in knowledge/.
 *
 * The Vite dev server serves the same API.
 */
import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

export const PREFIX = "/agent-api/projects"
const MAX_FILE = 25 * 1024 * 1024
const MAX_TEXT = 64 * 1024

type Meta = { id: string; name: string; description: string; instructions: string; created: number; updated: number }
type Knowledge = { name: string; size: number; updated: number }

const json = (data: unknown, status = 200) => Response.json(data, { status })
const fail = (status: number, message: string) => json({ error: message }, status)

function slug(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return `${base || "project"}-${randomBytes(3).toString("hex")}`
}

const validID = (id: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)

/** A knowledge file name that stays inside knowledge/ and is not hidden. */
function fileName(raw: string) {
  const name = raw
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120)
  return name && !name.startsWith(".") ? name : undefined
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.slice(0, max) : undefined
}

export function createProjects(workspace: string) {
  const root = join(workspace, "projects")
  const dir = (id: string) => join(root, id)

  async function meta(id: string): Promise<Meta | undefined> {
    try {
      return JSON.parse(await readFile(join(dir(id), "project.json"), "utf8")) as Meta
    } catch {
      return undefined
    }
  }

  async function knowledge(id: string): Promise<Knowledge[]> {
    const folder = join(dir(id), "knowledge")
    const names = await readdir(folder).catch(() => [] as string[])
    const files = await Promise.all(
      names
        .filter((name) => !name.startsWith("."))
        .map(async (name) => {
          const info = await stat(join(folder, name))
          return info.isFile() ? { name, size: info.size, updated: info.mtimeMs } : undefined
        }),
    )
    return files.filter((f): f is Knowledge => f !== undefined).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** AGENTS.md is what the agent sees; project.json keeps the user's own fields. */
  async function writeInstructions(project: Meta) {
    const files = await knowledge(project.id)
    const lines = [`# ${project.name}`, ""]
    if (project.description) lines.push(project.description, "")
    if (project.instructions.trim()) lines.push("## Project instructions", "", project.instructions.trim(), "")
    if (files.length) {
      lines.push(
        "## Project knowledge",
        "",
        "The user added these files to the project. They are in `knowledge/`; read the ones that bear on a request before answering it.",
        "",
        ...files.map((f) => `- knowledge/${f.name}`),
        "",
      )
    }
    await writeFile(join(dir(project.id), "AGENTS.md"), lines.join("\n"))
  }

  async function save(project: Meta) {
    project.updated = Date.now()
    await writeFile(join(dir(project.id), "project.json"), JSON.stringify(project, null, 2))
    await writeInstructions(project)
  }

  const last = new Map<string, Promise<unknown>>()
  /** Changes one project after the other, each from what is saved then: an upload may take longer than an edit. */
  function change(id: string, edit: (project: Meta) => unknown): Promise<Response> {
    const run = async () => {
      const project = await meta(id)
      if (!project) return fail(404, "project not found")
      await edit(project)
      await save(project)
      return json(await summary(project))
    }
    const next = (last.get(id) ?? Promise.resolve()).then(run, run)
    last.set(id, next)
    return next
  }

  async function summary(project: Meta) {
    const files = await knowledge(project.id)
    return { ...project, directory: dir(project.id), files }
  }

  async function list() {
    const ids = await readdir(root).catch(() => [] as string[])
    const all = await Promise.all(ids.filter(validID).map(meta))
    const projects = all.filter((p): p is Meta => p !== undefined).sort((a, b) => b.updated - a.updated)
    return Promise.all(projects.map(summary))
  }

  return async function handle(req: Request, url: URL): Promise<Response> {
    const parts = url.pathname.slice(PREFIX.length).split("/").filter(Boolean).map(decodeURIComponent)
    const [id, sub, name] = parts
    try {
      if (!id) {
        if (req.method === "GET") return json(await list())
        if (req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
          const title = text(body.name, 100)?.trim()
          if (!title) return fail(400, "name is required")
          const project: Meta = {
            id: slug(title),
            name: title,
            description: text(body.description, 500)?.trim() ?? "",
            instructions: text(body.instructions, MAX_TEXT) ?? "",
            created: Date.now(),
            updated: Date.now(),
          }
          await mkdir(join(dir(project.id), "knowledge"), { recursive: true })
          await save(project)
          return json(await summary(project), 201)
        }
        return fail(405, "method not allowed")
      }
      if (!validID(id)) return fail(400, "bad project id")
      const project = await meta(id)
      if (!project) return fail(404, "project not found")

      if (!sub) {
        if (req.method === "GET") return json(await summary(project))
        if (req.method === "PATCH") {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
          return await change(id, (project) => {
            const title = text(body.name, 100)?.trim()
            if (title) project.name = title
            const description = text(body.description, 500)
            if (description !== undefined) project.description = description.trim()
            const instructions = text(body.instructions, MAX_TEXT)
            if (instructions !== undefined) project.instructions = instructions
          })
        }
        if (req.method === "DELETE") {
          // Moved aside rather than erased, so a mistaken delete can be recovered from the workspace.
          const trash = join(workspace, ".trash")
          await mkdir(trash, { recursive: true })
          await rename(dir(id), join(trash, `${id}-${Date.now()}`))
          return new Response(null, { status: 204 })
        }
        return fail(405, "method not allowed")
      }

      if (sub === "files" && name) {
        const file = fileName(name)
        if (!file) return fail(400, "bad file name")
        const path = join(dir(id), "knowledge", file)
        if (req.method === "PUT") {
          const size = Number(req.headers.get("content-length") ?? 0)
          if (size > MAX_FILE) return fail(413, "file is larger than 25 MB")
          const data = new Uint8Array(await req.arrayBuffer())
          if (data.byteLength > MAX_FILE) return fail(413, "file is larger than 25 MB")
          return await change(id, async () => {
            await mkdir(join(dir(id), "knowledge"), { recursive: true })
            await writeFile(path, data)
          })
        }
        if (req.method === "DELETE") {
          return await change(id, () => rm(path, { force: true }))
        }
        return fail(405, "method not allowed")
      }
      return fail(404, "not found")
    } catch (err) {
      return fail(500, err instanceof Error ? err.message : String(err))
    }
  }
}
