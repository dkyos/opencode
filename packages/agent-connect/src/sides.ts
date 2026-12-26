/** The two sides over one store: the same for all who are let in, or with a part of its own for each person. */
import { createAdminSide, type AdminHub } from "./admin"
import { createApprovals } from "./approvals"
import type { Check } from "./auth"
import { createConnections } from "./connections"
import { createLog } from "./log"
import { createAgentSide } from "./mcp"
import type { Service } from "./services"
import { partOf, type Store } from "./store"

export function createSides(options: {
  store: Store
  local: boolean
  origin: string
  shared: boolean
  hub?: AdminHub
  services?: Service[]
}) {
  const { local, origin, services } = options
  const make = (owner: string) => {
    const store = options.shared ? options.store : partOf(options.store, owner)
    const parts = {
      connections: createConnections({ store, local, services }),
      approvals: createApprovals(store),
      log: createLog(store),
    }
    const check = async () => owner
    return {
      admin: createAdminSide({ ...parts, origin, check, hub: options.hub }),
      agent: createAgentSide({ ...parts, admin: origin, check }),
    }
  }
  const known = new Map<string, ReturnType<typeof make>>()
  const side = (name: "admin" | "agent") => (check: Check) => async (req: Request) => {
    const owner = await check(req)
    if (!owner) return new Response("forbidden", { status: 403 })
    const sides = known.get(owner) ?? make(owner)
    known.set(owner, sides)
    return sides[name](req)
  }
  return {
    admin: side("admin"),
    agent: side("agent"),
    /** Deletes everything of a person, their tokens too. */
    async forget(owner: string) {
      if (options.shared) throw new Error("the store is not divided by people")
      const store = partOf(options.store, owner)
      for (const collection of ["connections", "secrets", "catalogs", "logins", "approvals", "locks", "log"])
        for (;;) {
          const items = await store.list(collection)
          await Promise.all(items.map((item) => store.remove(collection, item.id)))
          if (items.length < 200) break
        }
      known.delete(owner)
    },
  }
}
