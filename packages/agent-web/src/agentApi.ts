/** Tells the sidebar to count again what waits for the user. */
export const recount = () => void window.dispatchEvent(new Event("agent-waits"))

/** Calls one of the gateway's own APIs, which answer an error with a sentence for the user. */
export async function agentApi<T>(path: string, method = "GET", body?: object): Promise<T> {
  const res = await fetch(`/agent-api/${path}`, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

/** Repeats `load` while the page is shown, and at once when it is again: a request keeps the server up and billed. */
export function whileShown(load: () => void, every: number) {
  const run = () => {
    if (!document.hidden) load()
  }
  const timer = setInterval(run, every)
  document.addEventListener("visibilitychange", run)
  return () => {
    clearInterval(timer)
    document.removeEventListener("visibilitychange", run)
  }
}
