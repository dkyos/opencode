/** What every server of the gateway and the hub starts with. */

/** A setting that must be there. */
export function env(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

/** A setting with several values, separated by commas. */
export const envList = (name: string) =>
  env(name)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)

/** What goes wrong in a request is written down, and nothing about it told to who asked. */
export function serve(
  options: { port: number; hostname: string; maxBody: number },
  handle: (req: Request) => Promise<Response>,
) {
  return Bun.serve({
    port: options.port,
    hostname: options.hostname,
    // Answers stream for as long as the agent works, and a call may wait ten minutes for the user.
    idleTimeout: 0,
    maxRequestBodySize: options.maxBody,
    fetch: (req) => {
      if (new URL(req.url).pathname === "/healthz") return new Response("ok")
      return handle(req).catch((err: Error) => {
        console.error(err.stack ?? String(err))
        return new Response("error", { status: 500 })
      })
    },
  })
}
