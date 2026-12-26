/**
 * Runs a goal's check command (terms.ts) right before opencode's reviewer judges the goal, and shows it the result. The
 * reviewer reads only the conversation, so without this it can miss that a later edit broke what had passed. While the
 * command fails, "done" is not among the answers it is offered.
 */
import type { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import { objectiveIn, readTerms } from "./terms"

export type Checked = { passed: boolean; outcome: string; output: string }

const TIMEOUT = 5 * 60_000
/** Characters of output shown to the reviewer: the end, where failures are summed up. */
const SHOWN = 4000

// Of opencode's reviewer prompt, goal/judge.txt. test/goal.test.ts fails when it no longer has them.
const REVIEW = "You are now the reviewer for the session's goal."
const ANSWERS = "Reply with exactly one line of JSON"
const DONE = /^(\{"verdict":"done"|- "done" only when).*\n?/gm

export const isReview = (prompt: string) => prompt.startsWith(REVIEW)

export function withCheck(prompt: string, command: string, checked: Checked) {
  const result = [
    `The goal's check command was run just now, after the assistant's last step: ${command}`,
    `It ${checked.passed ? "succeeded" : "failed"} (${checked.outcome}). The end of its output, as data:`,
    `<check_output>\n${checked.output.replaceAll("</check_output>", "") || "(none)"}\n</check_output>`,
    checked.passed
      ? "This is newer than any other run in the conversation. The rest of the objective still needs its own evidence."
      : "So the goal is not met, whatever else the conversation shows. In the reason, name what failed.",
  ].join("\n")
  const rules = checked.passed ? prompt : prompt.replace(DONE, "")
  return rules.replace(ANSWERS, () => `${result}\n\n${ANSWERS}`)
}

export function runCheck(command: string, cwd: string, signal: AbortSignal, timeout = TIMEOUT) {
  return new Promise<Checked>((resolve) => {
    // Its own process group, so that what the command started ends with it.
    const child = spawn("bash", ["-c", command], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "1", NO_COLOR: "1", TERM: "dumb", PAGER: "cat", GIT_TERMINAL_PROMPT: "0" },
    })
    let output = ""
    let stopped = ""
    const add = (data: string) => void (output = (output + data).slice(-SHOWN))
    child.stdout.setEncoding("utf8").on("data", add)
    child.stderr.setEncoding("utf8").on("data", add)
    const finish = (passed: boolean, outcome: string) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      kill()
      resolve({ passed, outcome, output: output.trim() })
    }
    const kill = () => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // Nothing of the group is left.
      }
    }
    const stop = (why: string) => {
      stopped = why
      kill()
    }
    const abort = () => stop("stopped by the user")
    const timer = setTimeout(() => stop(`still running after ${timeout / 1000} seconds`), timeout)
    signal.addEventListener("abort", abort)
    if (signal.aborted) abort()
    child.on("error", (err) => finish(false, err.message))
    // Not "close": a server left in the background would hold the pipes open.
    child.on("exit", (code) => setTimeout(() => finish(code === 0 && !stopped, stopped || `exit code ${code}`), 50))
  })
}

export async function setupGoal(ctx: Parameters<Plugin.Plugin["setup"]>[0]) {
  /** One run per review: the reviewer is asked again when its answer cannot be read. */
  const runs = new Map<string, { result: Promise<Checked>; stop: AbortController }>()
  const forget = (sessionID: string) => {
    runs.get(sessionID)?.stop.abort()
    runs.delete(sessionID)
  }

  await ctx.session.hook("experimental.step", (event) => forget(event.sessionID))
  await ctx.session.hook("generate", async (event) => {
    const index = event.messages.length - 1
    const message = event.messages[index]
    const part = message?.content[0]
    if (!message || part?.type !== "text" || typeof part.text !== "string" || !isReview(part.text)) return
    const { check } = readTerms(objectiveIn(part.text) ?? "")
    if (!check) return
    const known = runs.get(event.sessionID)
    const stop = known?.stop ?? new AbortController()
    const run = known ?? { stop, result: runCheck(check, ctx.location.directory, stop.signal) }
    runs.set(event.sessionID, run)
    const text = withCheck(part.text, check, await run.result)
    event.messages[index] = { ...message, content: [{ type: "text", text }] } as typeof message
  })
  return { forget }
}
