/** Tools with which the agent suggests a memory or a flow. Both wait on their page for the user (server/suggestions.ts). */
import type { Plugin } from "@opencode/plugin"
import { parseFlow } from "../server/flows"
import { dataDir } from "../server/state"
import { suggest } from "../server/suggestions"

export async function setupSuggest(ctx: Parameters<Plugin.Plugin["setup"]>[0]) {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "remember",
      description:
        "Suggest one lasting preference, fact about the user or decision to know in later chats. Only from what the user said themselves. The user decides on the 기억 page whether it is kept.",
      input: {
        type: "object",
        properties: { text: { type: "string", maxLength: 500, description: "One short sentence, in the user's language" } },
        required: ["text"],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        suggest(dataDir(), { type: "memory", session: context.sessionID, data: input })
        return { content: "Suggested. It counts once the user agrees on the 기억 page." }
      },
    })
    editor.add({
      name: "suggest_flow",
      description: [
        "Suggest a flow (반복 업무): recurring work as fixed steps, for when the user wants to repeat or schedule something. The user reviews, schedules and starts it on the 반복 업무 page.",
        'Steps: "agent" (you, only reading: files, web search, connected reads), "check" (another session judges the result of the agent step right before it against a criterion), "approve" (the user agrees; no text), "write" (you, carrying out what was approved; only right after "approve").',
        "Start with an agent step. Use as few steps as work: often one. A step sees the steps before it, but not this chat, so give it everything it needs.",
      ].join("\n"),
      input: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: 60 },
          steps: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: {
              type: "object",
              properties: { type: { type: "string", enum: ["agent", "check", "approve", "write"] }, text: { type: "string" } },
              required: ["type"],
              additionalProperties: false,
            },
          },
        },
        required: ["name", "steps"],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        parseFlow(input)
        suggest(dataDir(), { type: "flow", session: context.sessionID, data: input })
        return { content: "Suggested. The user can review, schedule and start it on the 반복 업무 page." }
      },
    })
  })
}
