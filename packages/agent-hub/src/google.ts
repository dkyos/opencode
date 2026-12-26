/** What Google gives a service on Cloud Run: tokens of the account it runs as, and the Cloud Run API. */
import { decodeJwt } from "jose"

/** A token that shows a service which only lets in some accounts who calls. `audience` is that service's address. */
export function identityTokens(host = process.env.GCE_METADATA_HOST ?? "metadata.google.internal") {
  const known = new Map<string, { token: string; until: number }>()
  return async (audience: string) => {
    const last = known.get(audience)
    if (last && last.until > Date.now()) return last.token
    const res = await fetch(
      `http://${host}/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(audience)}`,
      { headers: { "metadata-flavor": "Google" }, signal: AbortSignal.timeout(5_000) },
    )
    if (!res.ok) throw new Error(`metadata server answered ${res.status}`)
    const token = (await res.text()).trim()
    known.set(audience, { token, until: (decodeJwt(token).exp ?? 0) * 1000 - 5 * 60_000 })
    return token
  }
}

export type RunService = {
  uri?: string
  labels?: Record<string, string>
  reconciling?: boolean
  terminalCondition?: { state?: string; message?: string }
  template?: { containers?: { env?: { name: string; value?: string }[] }[] }
}
type Operation = { name: string; done?: boolean; error?: { message?: string } }

export function runApi(options: { project: string; region: string; token: () => Promise<string>; host?: string }) {
  const host = options.host ?? "https://run.googleapis.com"
  const parent = `projects/${options.project}/locations/${options.region}`
  const call = async (path: string, method = "GET", body?: unknown) =>
    fetch(`${host}/v2/${path}`, {
      method,
      headers: { authorization: `Bearer ${await options.token()}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    })
  const failed = async (what: string, res: Response) =>
    new Error(`${what}: run ${res.status} ${(await res.text()).slice(0, 300)}`)
  async function finish(what: string, res: Response) {
    if (!res.ok) throw await failed(what, res)
    let op = (await res.json()) as Operation
    for (const until = Date.now() + 5 * 60_000; !op.done; ) {
      if (Date.now() > until) throw new Error(`${what}: took too long`)
      await Bun.sleep(1000)
      const next = await call(op.name)
      if (!next.ok) throw await failed(what, next)
      op = (await next.json()) as Operation
    }
    if (op.error) throw new Error(`${what}: ${op.error.message}`)
  }
  return {
    async get(name: string) {
      const res = await call(`${parent}/services/${name}`)
      if (res.status === 404) return undefined
      if (!res.ok) throw await failed("get", res)
      return (await res.json()) as RunService
    },
    /** One that somebody else made meanwhile is fine. */
    async create(name: string, service: unknown) {
      const res = await call(`${parent}/services?serviceId=${name}`, "POST", service)
      if (res.status !== 409) await finish("create", res)
    },
    replace: async (name: string, service: unknown) =>
      finish("replace", await call(`${parent}/services/${name}`, "PATCH", service)),
    async remove(name: string) {
      const res = await call(`${parent}/services/${name}`, "DELETE")
      if (res.status !== 404) await finish("remove", res)
    },
  }
}
export type RunApi = ReturnType<typeof runApi>
