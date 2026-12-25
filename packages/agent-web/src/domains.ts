import type { HealthRecord } from "../domains/pharm/health"

// Client for the gateway's domains and health records API (server/domains-api.ts).
export type Dataset = {
  id: string
  title: string
  icon: string
  description: string
  sources: string[]
  notes: string[]
  ready: boolean
  size?: number
  date?: string
  counts: { label: string; value: number }[]
}
export type Product = { seq: string; name: string; company: string | null; ingredients: string[]; status: string }
export type Kind = HealthRecord["kind"]
export type Entry = HealthRecord & { checked_as: string[] | null }
export type Person = { birth?: string; ages?: number[]; pregnancy?: string }
export type Records = { person: Person } & Record<
  "medicines" | "past_medicines" | "allergies" | "conditions" | "past_conditions" | "reviews" | "notes",
  Entry[]
>
export type Draft = {
  id?: number
  kind: Kind
  name: string
  seq: string
  detail: string
  started: string
  ended: string
}

/** A conversation the search found; without a message only its title matched. */
export type Found = { sessionID: string; title: string; messageID?: string; before: string; match: string; after: string }

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/agent-api${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

export const searchChats = (query: string) => call<Found[]>(`/search?q=${encodeURIComponent(query)}`)

export const domainsApi = {
  list: () => call<Dataset[]>("/domains"),
  search: async (name: string) =>
    (await call<{ products: Product[] }>(`/domains/pharm/search?q=${encodeURIComponent(name)}`)).products,
}
export const healthApi = {
  get: () => call<Records>("/health"),
  save: (draft: Draft) => call<Records>("/health", "POST", draft),
  person: (person: { birth?: string; pregnancy?: string }) => call<Records>("/health", "PATCH", person),
  remove: (id: number) => call<Records>(`/health/${id}`, "DELETE"),
}
