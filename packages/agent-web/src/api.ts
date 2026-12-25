import { OpenCode, type OpenCodeEvent } from "@opencode/client"
import { standby } from "./standby"

// Same origin in every environment: Vite (dev) or the gateway (Cloud Run) forwards /api to
// `opencode serve` and adds the server credential, so the browser never holds the password.
export const client = OpenCode.make({ baseUrl: window.location.origin })

export type Event = OpenCodeEvent

type Listener = (event: Event) => void
const listeners = new Set<Listener>()
const reconnectListeners = new Set<() => void>()

/** Any conversation or background job of the server, not only those of this page: closing the stream may stop it. */
async function working() {
  const [sessions, jobs] = await Promise.all([
    client.session.active(),
    client.experimental.job.list({ status: "running" }),
  ])
  return Object.keys(sessions).length > 0 || jobs.length > 0
}

const shown = () =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (document.hidden) return
      document.removeEventListener("visibilitychange", check)
      resolve()
    }
    document.addEventListener("visibilitychange", check)
    check()
  })

/**
 * One shared event stream for the whole page; reconnects with backoff and tells callers to resync. An open stream keeps
 * the Cloud Run instance running and billed, so a hidden page closes it while the server has nothing to do.
 */
function run() {
  let attempt = 0
  let away = false
  let controller = new AbortController()
  document.addEventListener(
    "visibilitychange",
    standby({
      hidden: () => document.hidden,
      working,
      every: 60_000,
      leave: () => {
        away = true
        controller.abort()
      },
    }),
  )
  const loop = async () => {
    for (;;) {
      controller = new AbortController()
      try {
        for await (const event of client.event.subscribe({ signal: controller.signal })) {
          attempt = 0
          listeners.forEach((listener) => listener(event))
        }
      } catch {
        // Stream dropped (Cloud Run request timeout, network change, deploy). Fall through.
      }
      attempt++
      if (!away) await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 500 * 2 ** attempt)))
      // Also when it was closed during the wait above.
      if (away) {
        await shown()
        away = false
        attempt = 0
      }
      // Events sent while disconnected are lost: everyone refetches what they show.
      reconnectListeners.forEach((listener) => listener())
    }
  }
  void loop()
}
run()

export function onEvent(listener: Listener) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function onReconnect(listener: () => void) {
  reconnectListeners.add(listener)
  return () => void reconnectListeners.delete(listener)
}

export function sessionOf(event: Event): string | undefined {
  const data = (event as { data?: { sessionID?: unknown; form?: { sessionID?: unknown } } }).data
  const id = data?.sessionID ?? data?.form?.sessionID
  return typeof id === "string" ? id : undefined
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error && "message" in error) return String((error as { message: unknown }).message)
  return String(error)
}
