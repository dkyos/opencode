/**
 * What a goal may carry besides its text, as lines at its end: a command that has to succeed before the goal counts as
 * met, and the dollars it may spend. As text they reach the agent and the reviewer, last across restarts, and work from
 * the CLI's `/goal` too. The page reads them as well.
 */
export type Terms = { text: string; check?: string; budget?: number }

const LINES = /\n\s*(?:Check command: (?<check>[^\n]+)|Budget: \$(?<budget>\d+(?:\.\d+)?))\s*$/

export function readTerms(objective: string): Terms {
  const line = LINES.exec(objective)
  if (!line) return { text: objective.trim() }
  // The last one of a kind wins, as the lines are read from the end.
  const before = readTerms(objective.slice(0, line.index))
  if (line.groups?.check) return { ...before, check: line.groups.check.trim() }
  return { ...before, budget: Number(line.groups?.budget) }
}

export function writeTerms(terms: Terms) {
  return [
    terms.text.trim(),
    terms.check?.trim() ? `Check command: ${terms.check.trim().replace(/\s*\n\s*/g, " && ")}` : "",
    terms.budget ? `Budget: $${terms.budget}` : "",
  ]
    .filter(Boolean)
    .join("\n")
}

/** The objective inside one of opencode's goal prompts (packages/core/src/plugin/goal). */
export function objectiveIn(prompt: string) {
  return /<untrusted_objective>\n([\s\S]*?)\n<\/untrusted_objective>/
    .exec(prompt)?.[1]
    ?.replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
}
