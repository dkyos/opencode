import { useCallback, useEffect, useState } from "react"
import { errorText } from "./api"

// Client for the gateway's projects API (server/projects.ts).
export type KnowledgeFile = { name: string; size: number; updated: number }
export type Project = {
  id: string
  name: string
  description: string
  instructions: string
  created: number
  updated: number
  /** Absolute working directory: the project's chats are sessions located here. */
  directory: string
  files: KnowledgeFile[]
}

const BASE = "/agent-api/projects"

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, init)
  if (res.status === 204) return undefined as T
  const body = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

export const projectsApi = {
  list: () => call<Project[]>(""),
  create: (input: { name: string; description?: string }) => call<Project>("", jsonInit("POST", input)),
  update: (id: string, patch: Partial<Pick<Project, "name" | "description" | "instructions">>) =>
    call<Project>(`/${id}`, jsonInit("PATCH", patch)),
  remove: (id: string) => call<void>(`/${id}`, { method: "DELETE" }),
  upload: (id: string, file: File) =>
    call<Project>(`/${id}/files/${encodeURIComponent(file.name)}`, { method: "PUT", body: file }),
  removeFile: (id: string, name: string) => call<Project>(`/${id}/files/${encodeURIComponent(name)}`, { method: "DELETE" }),
}

export function useProjects() {
  const [projects, setProjects] = useState<Project[]>([])
  const [error, setError] = useState<string>()
  const reload = useCallback(async () => {
    try {
      setProjects(await projectsApi.list())
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  useEffect(() => void reload(), [reload])
  return { projects, error, reload, setProjects }
}
