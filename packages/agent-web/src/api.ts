import { OpenCode, type OpenCodeEvent } from "@opencode/client"

// Same origin in every environment: Vite (dev) or the gateway (Cloud Run) forwards /api to
// `opencode serve` and adds the server credential, so the browser never holds the password.
export const client = OpenCode.make({ baseUrl: window.location.origin })

export type Event = OpenCodeEvent

type Listener = (event: Event) => void
const listeners = new Set<Listener>()
const reconnectListeners = new Set<() => void>()

/** One shared event stream for the whole page; reconnects with backoff and tells callers to resync. */
function run() {
  let attempt = 0
  const loop = async () => {
    for (;;) {
      const controller = new AbortController()
      try {
        for await (const event of client.event.subscribe({ signal: controller.signal })) {
          attempt = 0
          listeners.forEach((listener) => listener(event))
        }
      } catch {
        // Stream dropped (Cloud Run request timeout, network change, deploy). Fall through.
      }
      attempt++
      await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 500 * 2 ** attempt)))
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
