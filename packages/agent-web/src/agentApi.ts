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
