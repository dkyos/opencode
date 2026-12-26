import { expect, test } from "bun:test"
import { createBudget } from "../plugin"
import { isReview, runCheck, withCheck } from "../plugin/goal"
import { objectiveIn, readTerms, writeTerms } from "../plugin/terms"

const prompts = `${import.meta.dir}/../../core/src/plugin/goal`
const review = async (objective: string) =>
  (await Bun.file(`${prompts}/judge.txt`).text())
    .replace("${objective}", () => objective.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"))
    .replace("${background}", "No background shells are running.")
const never = new AbortController().signal

test("a goal keeps its terms as text", () => {
  const terms = { text: "Fix the tests\nand the docs", check: "bun test && [ -f a.md ]", budget: 2.5 }
  expect(readTerms(writeTerms(terms))).toEqual(terms)
  expect(readTerms(writeTerms({ text: "Only text", check: " " }))).toEqual({ text: "Only text" })
  expect(readTerms("Budget: $3 is what lunch costs")).toEqual({ text: "Budget: $3 is what lunch costs" })
  expect(readTerms("Go\nBudget: $3\nCheck command: make")).toEqual({ text: "Go", budget: 3, check: "make" })
})

test("opencode's goal prompts still have what is read and changed here", async () => {
  const objective = writeTerms({ text: "a < b", check: "test 1 -lt 2 && echo '<ok>'" })
  const prompt = await review(objective)
  expect(isReview(prompt)).toBe(true)
  expect(objectiveIn(prompt)).toBe(objective)
  expect(await Bun.file(`${prompts}/kickoff.txt`).text()).toContain("<untrusted_objective>\n${objective}\n</untrusted_objective>")

  const passed = withCheck(prompt, "make", { passed: true, outcome: "exit code 0", output: "fine" })
  expect(passed).toContain('{"verdict":"done"')
  expect(passed.indexOf("fine")).toBeLessThan(passed.indexOf("Reply with exactly"))

  const failed = withCheck(prompt, "make", { passed: false, outcome: "exit code 2", output: "$& boom" })
  expect(failed).toContain("$& boom")
  expect(failed).not.toContain('"verdict":"done"')
  expect(failed).not.toContain('- "done" only')
  expect(failed).toContain('{"verdict":"continue"')
  expect(failed).toContain('{"verdict":"blocked"')
})

test("a check tells how the command ended and the end of what it printed", async () => {
  expect(await runCheck("echo out; echo err >&2", "/", never)).toMatchObject({ passed: true, outcome: "exit code 0" })
  const failed = await runCheck("yes line | head -5000; echo last; exit 3", "/", never)
  expect(failed).toMatchObject({ passed: false, outcome: "exit code 3" })
  expect(failed.output.endsWith("last")).toBe(true)
  expect(failed.output.length).toBeLessThanOrEqual(4000)
  expect((await runCheck("true", "/no/such/folder", never)).passed).toBe(false)
})

test("a check that hangs or is stopped fails, and leaves nothing running", async () => {
  expect(await runCheck("sleep 60 & sleep 60", "/", never, 200)).toMatchObject({ passed: false, outcome: "still running after 0.2 seconds" })
  const stop = new AbortController()
  const running = runCheck("sleep 60", "/", stop.signal)
  stop.abort()
  expect(await running).toMatchObject({ passed: false, outcome: "stopped by the user" })
  // A server left in the background neither blocks the check nor survives it.
  const left = await runCheck("sleep 60 & echo $!", "/", never)
  expect(left.passed).toBe(true)
  await Bun.sleep(50)
  expect(() => process.kill(Number(left.output), 0)).toThrow()
})

test("a goal's own budget replaces the usual one", () => {
  const budget = createBudget(1)
  budget.add(0.9)
  expect(budget.step()).toBe("wrap-up")
  budget.allow(3)
  expect([budget.step(), budget.exceeded()]).toEqual([undefined, false])
  budget.add(1.6)
  expect(budget.step()).toBe("wrap-up")
  budget.add(0.5)
  expect(budget.exceeded()).toBe(true)
})
