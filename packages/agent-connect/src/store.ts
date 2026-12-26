/**
 * Where the gateway keeps its records: Firestore on Cloud Run, SQLite on this machine.
 *
 * Every record is sealed with AES-256-GCM under a key only this service's account can read, and bound to its place. So
 * whoever else reaches the database can neither read a token nor write a grade or an approval of their own. Putting an
 * older copy of a record back is not noticed.
 *
 * `version` makes changes safe between the two services: `put` with one fails when the record changed meanwhile.
 */
import { Database } from "bun:sqlite"
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

export type Found<T> = { id: string; data: T; version: string }
/** `version` null: only when there is none yet. Left out: whatever is there. */
export type PutOptions = { version?: string | null; expires?: number }
export type Store = {
  get<T>(collection: string, id: string): Promise<Found<T> | undefined>
  /** Answers false when `version` no longer holds. */
  put(collection: string, id: string, data: unknown, options?: PutOptions): Promise<boolean>
  remove(collection: string, id: string): Promise<void>
  /** In the order of their ids. */
  list<T>(collection: string, limit?: number): Promise<Found<T>[]>
}

/** The same without knowledge of what it stores. */
export type Backend = {
  get(collection: string, id: string): Promise<{ sealed: string; version: string } | undefined>
  put(collection: string, id: string, sealed: string, options: PutOptions): Promise<boolean>
  remove(collection: string, id: string): Promise<void>
  list(collection: string, limit: number): Promise<{ id: string; sealed: string; version: string }[]>
}

export function sealed(backend: Backend, key: Buffer): Store {
  if (key.length !== 32) throw new Error("the key must be 32 bytes")
  const place = (collection: string, id: string) => Buffer.from(`${collection}/${id}`)
  const seal = (collection: string, id: string, data: unknown) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(place(collection, id))
    const body = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")
  }
  const open = (collection: string, id: string, text: string) => {
    const bytes = Buffer.from(text, "base64")
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 })
      .setAAD(place(collection, id))
      .setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"))
  }
  return {
    async get<T>(collection: string, id: string) {
      const found = await backend.get(collection, id)
      return found && { id, data: open(collection, id, found.sealed) as T, version: found.version }
    },
    put: (collection, id, data, options = {}) => backend.put(collection, id, seal(collection, id, data), options),
    remove: (collection, id) => backend.remove(collection, id),
    async list<T>(collection: string, limit = 200) {
      return (await backend.list(collection, limit)).flatMap((item) => {
        try {
          return [{ id: item.id, data: open(collection, item.id, item.sealed) as T, version: item.version }]
        } catch {
          // One that someone else wrote must not take the others down with it.
          console.error(`store: ${collection}/${item.id} was not written by this service`)
          return []
        }
      })
    },
  }
}

/** The part of a store that is one person's. In Firestore these are collections below a document, which keep their names. */
export function partOf(store: Store, owner: string): Store {
  const at = (collection: string) => `people/${createHash("sha256").update(owner).digest("hex")}/${collection}`
  return {
    get: (collection, id) => store.get(at(collection), id),
    put: (collection, id, data, options) => store.put(at(collection), id, data, options),
    remove: (collection, id) => store.remove(at(collection), id),
    list: (collection, limit) => store.list(at(collection), limit),
  }
}

export function sqlite(file: string): Backend {
  const db = new Database(file, { create: true })
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA busy_timeout = 5000")
  db.run(
    "CREATE TABLE IF NOT EXISTS record (collection TEXT, id TEXT, sealed TEXT, version TEXT, expires INTEGER, PRIMARY KEY (collection, id))",
  )
  db.run("DELETE FROM record WHERE expires < ?", [Date.now()])
  type Row = { id: string; sealed: string; version: string }
  return {
    get: async (collection, id) =>
      db.query<Row, [string, string]>("SELECT * FROM record WHERE collection = ? AND id = ?").get(collection, id) ??
      undefined,
    async put(collection, id, text, { version, expires }) {
      const next = crypto.randomUUID()
      const until = expires ?? null
      if (version === null)
        return (
          db.run("INSERT OR IGNORE INTO record VALUES (?, ?, ?, ?, ?)", [collection, id, text, next, until]).changes > 0
        )
      if (version === undefined)
        return (
          db.run("INSERT OR REPLACE INTO record VALUES (?, ?, ?, ?, ?)", [collection, id, text, next, until]).changes >
          0
        )
      return (
        db.run(
          "UPDATE record SET sealed = ?, version = ?, expires = ? WHERE collection = ? AND id = ? AND version = ?",
          [text, next, until, collection, id, version],
        ).changes > 0
      )
    },
    async remove(collection, id) {
      db.run("DELETE FROM record WHERE collection = ? AND id = ?", [collection, id])
    },
    list: async (collection, limit) =>
      db
        .query<Row, [string, number]>("SELECT * FROM record WHERE collection = ? ORDER BY id LIMIT ?")
        .all(collection, limit),
  }
}

/** Firestore over REST. `expires` is a field that a TTL policy deletes by (deploy/setup-gcp.sh). */
export function firestore(options: {
  project: string
  database: string
  token: () => Promise<string>
  host?: string
}): Backend {
  const root = `projects/${options.project}/databases/${options.database}/documents`
  const base = `${options.host ?? "https://firestore.googleapis.com"}/v1/${root}`
  type Doc = { name: string; updateTime: string; fields: { sealed: { stringValue: string } } }
  const call = async (path: string, init: RequestInit = {}) =>
    fetch(base + path, {
      ...init,
      headers: { authorization: `Bearer ${await options.token()}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
    })
  const at = (collection: string, id: string) => `/${collection}/${encodeURIComponent(id)}`
  const failed = async (res: Response) => new Error(`firestore ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return {
    async get(collection, id) {
      const res = await call(at(collection, id))
      if (res.status === 404) return undefined
      if (!res.ok) throw await failed(res)
      const doc = (await res.json()) as Doc
      return { sealed: doc.fields.sealed.stringValue, version: doc.updateTime }
    },
    async put(collection, id, text, { version, expires }) {
      // A commit carries the condition in its body; the emulator misreads a time in the address of a PATCH.
      const only = version === null ? { exists: false } : { updateTime: version }
      const res = await call(":commit", {
        method: "POST",
        body: JSON.stringify({
          writes: [
            {
              update: {
                name: `${root}/${collection}/${id}`,
                fields: {
                  sealed: { stringValue: text },
                  ...(expires ? { expires: { timestampValue: new Date(expires).toISOString() } } : {}),
                },
              },
              ...(version === undefined ? {} : { currentDocument: only }),
            },
          ],
        }),
      })
      if (res.ok) return true
      const answer = await res.text()
      // Someone else was faster: the record is there already, gone, or another version.
      const lost = /"status":\s*"(FAILED_PRECONDITION|ALREADY_EXISTS|NOT_FOUND|ABORTED)"/.test(answer)
      if (version !== undefined && lost) return false
      throw new Error(`firestore ${res.status}: ${answer.slice(0, 300)}`)
    },
    async remove(collection, id) {
      const res = await call(at(collection, id), { method: "DELETE" })
      if (!res.ok && res.status !== 404) throw await failed(res)
    },
    async list(collection, limit) {
      const docs: Doc[] = []
      let next: string | undefined
      do {
        // An answer has 300 at most, whatever is asked for.
        const page = new URLSearchParams({ pageSize: String(Math.min(300, limit - docs.length)), ...(next ? { pageToken: next } : {}) })
        const res = await call(`/${collection}?${page}`)
        if (!res.ok) throw await failed(res)
        const body = (await res.json()) as { documents?: Doc[]; nextPageToken?: string }
        docs.push(...(body.documents ?? []))
        next = body.nextPageToken
      } while (next && docs.length < limit)
      return docs.map((doc) => ({
        id: decodeURIComponent(doc.name.slice(doc.name.lastIndexOf("/") + 1)),
        sealed: doc.fields.sealed.stringValue,
        version: doc.updateTime,
      }))
    },
  }
}

/** The access token of the account the service runs as. */
export function metadataToken() {
  let known: { token: string; until: number } | undefined
  return async () => {
    if (known && known.until > Date.now()) return known.token
    const res = await fetch(
      `http://${process.env.GCE_METADATA_HOST ?? "metadata.google.internal"}/computeMetadata/v1/instance/service-accounts/default/token`,
      { headers: { "metadata-flavor": "Google" }, signal: AbortSignal.timeout(5_000) },
    )
    if (!res.ok) throw new Error(`metadata server answered ${res.status}`)
    const body = (await res.json()) as { access_token: string; expires_in: number }
    known = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 }
    return known.token
  }
}

/** An id that sorts the newest first. */
export const newestFirst = (now = Date.now()) =>
  `${String(1e14 - now).padStart(15, "0")}-${randomBytes(16).toString("hex")}`
