/**
 * How far the agent may go on one request, as opencode config: model steps per turn (AGENT_STEPS, at the last one it must
 * answer without tools), and the limits plugin/index.ts keeps, with AGENT_BUDGET_USD per request (0 turns the budget off).
 *
 * AUTO_MODELS ("provider/fast,balanced,strong") are the models Auto picks from (plugin/auto); empty leaves Auto out. Auto
 * itself, "provider/auto", is an alias of the fast one that the plugin sends elsewhere.
 *
 * With CONNECT_URL the connection gateway asks before a write, so opencode does not ask a second time.
 *
 * With HUB_MODELS (packages/agent-hub) the models are reached through the hub alone, which knows the prices and limits.
 *
 * `bun server/loop.ts [plugin]` prints it for ./run.sh server and cli. The CLI, which names its plugin, has no reply styles.
 */
import { resolve } from "node:path"
import { IDENTITY, tokenCommand } from "./connect"
import { createMemory, memoryFile } from "./memory"
import { dataDir } from "./state"
import { createStyles, styleFile } from "./styles"

export const AUTO_MODELS = "google-vertex/gemini-3.5-flash-lite,gemini-4-hydrogen,gemini-4-neon"

/** Tools of the "openwiki" connector that write: each call asks the user first, whatever was allowed before. */
const ASK = [
  "openwiki_add_comment",
  "openwiki_add_database_row",
  "openwiki_add_html",
  "openwiki_create_page",
  "openwiki_trash_page",
  "openwiki_update_page",
  "openwiki_upload_file",
]

/** opencode's own schedules are off in the web app: flows (flows.ts) ask before a write and have a daily limit. The CLI keeps them. */
export const WEB_CONFIG = { automations: false }

export function loopConfig(plugin: string, env: Record<string, string | undefined> = process.env, suggest = false) {
  const steps = positive(env.AGENT_STEPS, 30)
  const auto = autoModels(env)
  const agents = ["build", "general", "explore"]
  const connect = env.CONNECT_URL?.trim()
  const hub = env.HUB_MODELS ? (JSON.parse(env.HUB_MODELS) as Record<string, Record<string, unknown>>) : undefined
  const policies = [
    // Without this an "always" would answer every later call.
    ...(connect
      ? []
      : ASK.map((action) => ({ action: "experimental.tool.auto", resource: `${action}:*`, effect: "deny" }))),
    ...(hub
      ? [
          { action: "provider.use", resource: "*", effect: "deny" },
          ...Object.keys(hub).map((id) => ({ action: "provider.use", resource: id, effect: "allow" })),
        ]
      : []),
  ]
  const providers = { ...hub }
  if (auto) {
    const known = hub?.[auto.provider]
    const models = { ...(known?.models as object | undefined), auto: { modelID: auto.models[0], name: "Auto" } }
    providers[auto.provider] = { ...known, models }
  }
  return {
    ...(connect
      ? { identities: { [IDENTITY]: { type: "command", name: "연결 게이트웨이", command: tokenCommand(connect) } } }
      : {
          permissions: ASK.map((action) => ({ action, resource: "*", effect: "ask" })),
        }),
    ...(steps ? { agents: Object.fromEntries(agents.map((id) => [id, { steps: Math.ceil(steps) }])) } : {}),
    ...(policies.length ? { policies } : {}),
    ...(Object.keys(providers).length ? { providers } : {}),
    plugins: [
      {
        package: resolve(plugin),
        options: {
          budget: positive(env.AGENT_BUDGET_USD, 1),
          ...(auto ? { auto } : {}),
          ...(connect ? { connect } : {}),
          // The app has pages on which the user decides on a suggested memory or flow.
          ...(suggest ? { suggest } : {}),
        },
      },
    ],
  }
}

/** The provider and the models Auto picks from, unless it is left out. */
export function autoModels(env: Record<string, string | undefined> = process.env) {
  const auto = env.AUTO_MODELS ?? AUTO_MODELS
  if (!auto) return undefined
  const slash = auto.indexOf("/")
  const models = auto
    .slice(slash + 1)
    .split(",")
    .map((id) => id.trim())
  return { provider: auto.slice(0, slash), models }
}

/** A setting that is no number must not silently remove a limit. */
function positive(value: string | undefined, fallback: number) {
  const number = Number(value?.trim() || fallback)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

if (import.meta.main) {
  const model = process.env.DEFAULT_MODEL
  const plugin = process.argv[2]
  if (!plugin) {
    createStyles(dataDir())
    createMemory(dataDir())
  }
  console.log(
    JSON.stringify({
      ...(model ? { model } : {}),
      ...(plugin ? {} : { ...WEB_CONFIG, instructions: [styleFile(dataDir()), memoryFile(dataDir())] }),
      ...loopConfig(plugin ?? resolve(import.meta.dir, "../plugin"), process.env, !plugin),
    }),
  )
}
