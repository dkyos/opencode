/** The saved state of the cells in Cloud Storage, as <cell>/<name>. The bucket keeps older versions (deploy/setup.sh). */
import { outdated, type Objects, type Version } from "./objects"

type Item = { name: string; generation: string; size: string; timeCreated: string; timeDeleted?: string }

export function bucketObjects(options: { bucket: string; token: () => Promise<string>; host?: string }): Objects {
  const host = options.host ?? "https://storage.googleapis.com"
  const base = `${host}/storage/v1/b/${options.bucket}/o`
  const call = async (url: string, init: RequestInit = {}) =>
    fetch(url, {
      signal: AbortSignal.timeout(60_000),
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${await options.token()}` },
    })
  const failed = async (what: string, res: Response) =>
    new Error(`${what}: storage ${res.status} ${(await res.text()).slice(0, 300)}`)
  const at = (cell: string, name: string) => `${base}/${encodeURIComponent(`${cell}/${name}`)}`

  async function items(prefix: string) {
    const found: Item[] = []
    let next: string | undefined
    do {
      const query = new URLSearchParams({ versions: "true", prefix, ...(next ? { pageToken: next } : {}) })
      const res = await call(`${base}?${query}`)
      if (!res.ok) throw await failed("list", res)
      const body = (await res.json()) as { items?: Item[]; nextPageToken?: string }
      found.push(...(body.items ?? []))
      next = body.nextPageToken
    } while (next)
    return found
  }
  const newestFirst = (list: Item[]): Version[] =>
    list
      .map((item) => ({
        generation: item.generation,
        at: Date.parse(item.timeCreated),
        size: Number(item.size),
        current: !item.timeDeleted,
      }))
      .sort((a, b) => (BigInt(b.generation) > BigInt(a.generation) ? 1 : -1))
  const drop = async (name: string, generation: string) => {
    const res = await call(`${base}/${encodeURIComponent(name)}?generation=${generation}`, { method: "DELETE" })
    if (!res.ok && res.status !== 404) throw await failed("delete", res)
  }
  const versions = async (cell: string, name: string) =>
    newestFirst((await items(`${cell}/`)).filter((item) => item.name === `${cell}/${name}`))
  const upload = (cell: string, name: string, type: string, match?: string) => {
    const query = new URLSearchParams({ uploadType: type, name: `${cell}/${name}` })
    if (match !== undefined) query.set("ifGenerationMatch", match)
    return `${host}/upload/storage/v1/b/${options.bucket}/o?${query}`
  }

  return {
    versions,
    async all(name) {
      const found = new Map<string, Item[]>()
      for (const item of await items("")) {
        const cut = item.name.indexOf("/")
        const cell = item.name.slice(0, cut)
        if (item.name.slice(cut + 1) === name) found.set(cell, [...(found.get(cell) ?? []), item])
      }
      return new Map([...found].map(([cell, list]) => [cell, newestFirst(list)]))
    },
    async restore(cell, name, generation) {
      let token: string | undefined
      do {
        const query = new URLSearchParams({ sourceGeneration: generation, ...(token ? { rewriteToken: token } : {}) })
        const target = at(cell, name).slice(host.length + "/storage/v1".length)
        const res = await call(`${at(cell, name)}/rewriteTo${target}?${query}`, { method: "POST" })
        if (res.status === 404) return false
        if (!res.ok) throw await failed("restore", res)
        const body = (await res.json()) as { done: boolean; rewriteToken?: string }
        token = body.done ? undefined : body.rewriteToken
      } while (token)
      return true
    },
    async clear(cell) {
      for (const item of await items(`${cell}/`)) await drop(item.name, item.generation)
      const left = await items(`${cell}/`)
      if (left.length) throw new Error(`${left.length} objects of ${cell} are left`)
    },
    async find(cell, name) {
      const res = await call(at(cell, name))
      if (res.status === 404) return undefined
      if (!res.ok) throw await failed("find", res)
      const { generation } = (await res.json()) as Item
      return {
        generation,
        async body() {
          const data = await call(`${at(cell, name)}?alt=media&generation=${generation}`, {
            signal: AbortSignal.timeout(10 * 60_000),
          })
          if (!data.ok || !data.body) throw await failed("read", data)
          return data.body
        },
      }
    },
    async put(cell, name, body, match) {
      // Short ones only: a snapshot goes to the address `begin` gives.
      const res = await call(upload(cell, name, "media", match), {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: await body.arrayBuffer(),
      })
      if (res.status === 412) return undefined
      if (!res.ok) throw await failed("put", res)
      return ((await res.json()) as Item).generation
    },
    async begin(cell, name, size, match) {
      for (const item of outdated(await versions(cell, name))) await drop(`${cell}/${name}`, item.generation)
      const res = await call(upload(cell, name, "resumable", match), {
        method: "POST",
        headers: { "x-upload-content-type": "application/gzip", "x-upload-content-length": String(size) },
      })
      if (res.status === 412) return null
      const location = res.headers.get("location")
      if (!res.ok || !location) throw await failed("begin", res)
      return location
    },
    async remove(cell, name) {
      const res = await call(at(cell, name), { method: "DELETE" })
      if (!res.ok && res.status !== 404) throw await failed("remove", res)
    },
  }
}
