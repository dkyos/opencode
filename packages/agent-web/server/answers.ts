/** How the gateway's own APIs answer. */
export const fail = (status: number, error: string) => Response.json({ error }, { status })
/** For the user to read as it is. */
export class Refused extends Error {}

/** Does what a request asks and answers with how things are then. What goes wrong is told to the user as `sorry`. */
export const respond = (name: string, sorry: string, work: Promise<unknown>, view: () => unknown) =>
  work.then(
    () => Response.json(view(), { headers: { "cache-control": "no-store" } }),
    (err: Error) => {
      if (err instanceof Refused) return fail(400, err.message)
      console.error(`${name}: ${err.message}`)
      return fail(500, sorry)
    },
  )
