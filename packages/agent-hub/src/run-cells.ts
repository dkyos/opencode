/**
 * The cells on Cloud Run: a service for each person, with one instance at most, which is off while nobody uses it.
 *
 * The agent's shell can get a token of the account its service runs as, so that account may do nothing at all. What a cell
 * needs it gets from the hub, with its own key. Only the hub's accounts may call a cell.
 *
 * A service is made when its owner first comes, and made again with the current image when they come after a deploy.
 */
import { createHash } from "node:crypto"
import type { Cells } from "./cells"
import type { RunApi, RunService } from "./google"
import type { Keys } from "./keys"
import type { Members } from "./members"
import type { Objects } from "./objects"

const OWNER = "agent/owner.json"
const HANDOVER = "agent/handover.json"
/** After this long without a request the instance may be gone, and the next request would wait for a new one. */
const WARM = 10 * 60_000

export const nameOf = (id: string) => `cell-${id}`

export function runCells(options: {
  api: RunApi
  members: Members
  objects: Objects
  keys: Keys
  identity: (audience: string) => Promise<string>
  /** Of agent-web, by a tag of its own for each build: one that moves would not be noticed. */
  image: string
  account: string
  cpu?: string
  memory?: string
  env: Record<string, string>
}): Cells {
  const { api, members, objects } = options
  const known = new Map<string, { url: URL; at: number; used: number }>()
  const starting = new Map<string, Promise<URL>>()
  const pass = async (url: URL) => ({
    "x-serverless-authorization": `Bearer ${await options.identity(url.origin)}`,
  })

  function body(id: string, key: string) {
    const env = { ...options.env, CELL_ID: id, STATE_BUCKET: id, HUB_PUBLIC_KEY: options.keys.open }
    const template = {
      serviceAccount: options.account,
      timeout: "3600s",
      maxInstanceRequestConcurrency: 80,
      scaling: { minInstanceCount: 0, maxInstanceCount: 1 },
      containers: [
        {
          image: options.image,
          env: Object.entries(env).map(([name, value]) => ({ name, value })),
          // The agent works on after a request was answered.
          resources: {
            limits: { cpu: options.cpu ?? "1", memory: options.memory ?? "2Gi" },
            cpuIdle: false,
            startupCpuBoost: true,
          },
          startupProbe: {
            httpGet: { path: "/healthz" },
            initialDelaySeconds: 1,
            periodSeconds: 2,
            timeoutSeconds: 2,
            failureThreshold: 60,
          },
        },
      ],
    }
    const spec = createHash("sha256").update(JSON.stringify(template)).digest("hex").slice(0, 32)
    const [container] = template.containers
    return {
      spec,
      service: {
        labels: { app: "agent-cell", spec },
        ingress: "INGRESS_TRAFFIC_ALL",
        template: {
          ...template,
          // Another one each time, so that a revision that failed is not taken for this one.
          labels: { boot: String(Date.now()) },
          containers: [{ ...container, env: [...container!.env, { name: "STATE_ACCESS_TOKEN", value: key }] }],
        },
      },
    }
  }

  const works = (service: RunService) =>
    service.reconciling || (service.terminalCondition?.state ?? "CONDITION_SUCCEEDED") === "CONDITION_SUCCEEDED"

  /** Makes the service if there is none, or it is not the current one. */
  async function ensure(id: string) {
    const [name, found] = [nameOf(id), await api.get(nameOf(id))]
    if (!found) await api.create(name, body(id, await members.key(id)).service)
    else if (found.labels?.spec !== body(id, "").spec || !works(found)) {
      // The instance that is still up saves with the key it has, so that stays.
      const old = found.template?.containers?.[0]?.env?.find((item) => item.name === "STATE_ACCESS_TOKEN")?.value ?? ""
      const good = (await members.holder(old))?.id === id
      await api.replace(name, body(id, good ? old : await members.key(id)).service)
    }
    for (let i = 0; i < 120; i++) {
      const service = await api.get(name)
      if (service?.uri && !service.reconciling) {
        if (!works(service)) throw new Error(`${name}: ${service.terminalCondition?.message}`)
        await members.place(id, service.uri)
        return new URL(service.uri)
      }
      await Bun.sleep(1000)
    }
    throw new Error(`${name} did not get ready`)
  }

  /** Waits until the cell itself answers, which starts an instance. */
  async function warm(id: string, url: URL) {
    const user = async () => options.keys.sign(`cell:${id}`, { email: "hub", role: "member" }, 60)
    let last = ""
    for (const until = Date.now() + 2 * 60_000; Date.now() < until; ) {
      const res = await fetch(new URL("/agent.json", url), {
        headers: { ...(await pass(url)), "x-agent-user": await user() },
        signal: AbortSignal.timeout(90_000),
      }).catch((err: Error) => err)
      if (res instanceof Response && res.ok) return
      last = res instanceof Response ? String(res.status) : res.message
      await Bun.sleep(1000)
    }
    throw new Error(`${nameOf(id)} does not answer: ${last}`)
  }

  const isUp = async (id: string) => Boolean(await objects.find(id, OWNER))
  async function gone(id: string, most: number) {
    for (const until = Date.now() + most; Date.now() < until; ) {
      if (!(await isUp(id))) return true
      await Bun.sleep(500)
    }
    return false
  }

  return {
    pass,
    ready(id, since = 0) {
      const entry = known.get(id)
      if (!entry || entry.at < since || Date.now() - entry.used > WARM) return undefined
      entry.used = Date.now()
      return entry.url
    },
    start(id) {
      const running = starting.get(id)
      if (running) return running
      const url = (async () => {
        const at = Date.now()
        const url = await ensure(id)
        await warm(id, url)
        known.set(id, { url, at, used: Date.now() })
        return url
      })().finally(() => starting.delete(id))
      starting.set(id, url)
      return url
    },
    async stop(id, then) {
      const owner = await members.byCell(id)
      const halt = async (until: number) => owner && void (await members.change(owner.email, { halt: until }))
      // Nobody gets to the cell from here on, in any process of the hub.
      await halt(Date.now() + 10 * 60_000)
      try {
        if (await isUp(id)) {
          // As in a deploy: it stops, saves and leaves. One that does not answer is not waited for long.
          await objects.put(id, HANDOVER, Response.json({ id: "hub" }))
          await gone(id, 30_000)
        }
        await api.remove(nameOf(id))
        await members.place(id, undefined)
        if (await isUp(id)) await gone(id, 12_000)
        // Without this mark one that is still there saves nothing more.
        await objects.remove(id, OWNER)
        await objects.remove(id, HANDOVER)
        await then?.()
        if ((await members.byCell(id))?.active) await ensure(id)
      } finally {
        await halt(Date.now())
      }
    },
    // The disk went with the service.
    clear: () => {},
    running: async () =>
      [...(await objects.all(OWNER))].flatMap(([id, versions]) =>
        versions[0]?.current ? [{ id, since: versions[0].at }] : [],
      ),
  }
}
