/**
 * How far the agent may go on one request, as opencode config: model steps per turn (AGENT_STEPS, at the last one it must
 * answer without tools), and the limits plugin/index.ts keeps, with AGENT_BUDGET_USD per request (0 turns the budget off).
 *
 * `bun server/loop.ts` prints it for ./run.sh server.
 */
import { resolve } from "node:path"

export function loopConfig(plugin: string, env: Record<string, string | undefined> = process.env) {
  const steps = positive(env.AGENT_STEPS, 30)
  const agents = ["build", "general", "explore"]
  return {
    ...(steps ? { agents: Object.fromEntries(agents.map((id) => [id, { steps: Math.ceil(steps) }])) } : {}),
    plugins: [{ package: resolve(plugin), options: { budget: positive(env.AGENT_BUDGET_USD, 1) } }],
  }
}

/** A setting that is no number must not silently remove a limit. */
function positive(value: string | undefined, fallback: number) {
  const number = Number(value?.trim() || fallback)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

if (import.meta.main) {
  const model = process.env.DEFAULT_MODEL
  console.log(JSON.stringify({ ...(model ? { model } : {}), ...loopConfig(resolve(import.meta.dir, "../plugin")) }))
}
