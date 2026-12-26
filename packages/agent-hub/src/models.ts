/**
 * The models people may use, from the environment:
 *
 *   RELAY         the services, as {"google-vertex":{"kind":"vertex","project":"…"}} or {"name":{"kind":"openai",
 *                 "url":"…/v1","key":"NAME_OF_ENV","name":"…","models":{"id":{"name":"…","cost":{"input":1,"output":2}}}}}
 *   MODELS        the "provider/model" that are offered: every one with a price when it is empty
 *   AUTO_MODELS   those among which "auto" chooses, as "provider/small,middle,large"
 */
import type { Audit } from "./audit"
import { createPrices, type Price } from "./prices"
import { createRelay, type Provider } from "./relay"
import type { Usage } from "./usage"

type Named =
  | { kind: "vertex"; project: string; location?: string; url?: string }
  | { kind: "openai"; url: string; key?: string; name?: string; models: Record<string, { name?: string; cost: Price }> }

const named = () => JSON.parse(process.env.RELAY || "{}") as Record<string, Named>
const list = (text: string) =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)

/** `token` is for Vertex, `file` keeps the prices for when they cannot be read anew. */
export function relayOf(options: { token: () => Promise<string>; file: string; usage: Usage; audit: Audit }) {
  const services = named()
  const [provider = "", ...rest] = (process.env.AUTO_MODELS ?? "").split("/")
  const auto = list(rest.join("/")).map((id) => `${provider}/${id}`)
  const offered = list(process.env.MODELS ?? "")
  return createRelay({
    providers: Object.fromEntries(
      Object.entries(services).map(([id, item]): [string, Provider] => [
        id,
        item.kind === "vertex"
          ? { ...item, location: item.location ?? "global", token: options.token }
          : { ...item, token: async () => (item.key ? (process.env[item.key] ?? "") : "") },
      ]),
    ),
    models: offered.length ? [...new Set([...offered, ...auto])] : [],
    prices: createPrices({
      file: options.file,
      own: Object.fromEntries(
        Object.entries(services).flatMap(([id, item]) =>
          item.kind === "openai"
            ? [[id, Object.fromEntries(Object.entries(item.models).map(([name, model]) => [name, model.cost]))]]
            : [],
        ),
      ),
    }),
    usage: options.usage,
    audit: options.audit,
  })
}

/** What every cell gets in its environment. It knows the same services as being at the hub, with its own key. */
export function cellEnv(options: { service: string; admin: string; connect: string }): Record<string, string> {
  const models = Object.fromEntries(
    Object.entries(named()).map(([id, item]) => {
      const [baseURL, key] = [`${options.service}/models/${id}`, "{env:STATE_ACCESS_TOKEN}"]
      if (item.kind === "vertex")
        return [id, { settings: { baseURL, accessToken: key, project: "hub", location: "global" } }]
      return [
        id,
        {
          name: item.name ?? id,
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL, apiKey: key },
          models: item.models,
        },
      ]
    }),
  )
  return {
    HUB_URL: options.service,
    STATE_API: options.service,
    HUB_ADMIN_URL: options.admin,
    CONNECT_URL: options.connect,
    HUB_MODELS: JSON.stringify(models),
    AUTO_MODELS: process.env.AUTO_MODELS ?? "",
    MODELS: process.env.MODELS ?? "",
    DEFAULT_MODEL: process.env.DEFAULT_MODEL ?? "",
    // Further ones, named by whoever starts the hub.
    ...Object.fromEntries(
      list(process.env.CELL_ENV ?? "").flatMap((name) => {
        const value = process.env[name]
        return value === undefined ? [] : [[name, value]]
      }),
    ),
  }
}
