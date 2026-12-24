/**
 * Stdio MCP server for the pharm domain. PHARM_DB is the path of pharm.sqlite, HEALTH_DB that of the user's own health
 * records; without HEALTH_DB the health tools are left out.
 */
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { KINDS, openHealth, type PersonInput, PREGNANCY, type SaveInput } from "./health"
import { type CheckInput, openPharm } from "./pharm"

const health = process.env.HEALTH_DB ? openHealth(process.env.HEALTH_DB) : undefined
const pharm = openPharm(process.env.PHARM_DB ?? "", health)
type PersonArgs = Pick<CheckInput, "age" | "pregnant" | "someone_else">
const person = {
  age: { type: "number", description: "Age in years, only if the user gave it now" },
  pregnant: { type: "boolean", description: "Only if the user said so" },
  someone_else: {
    type: "boolean",
    description: "True when the medicine is for another person (a child, a parent): leaves the user's records out",
  },
} as const
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] })

serveStdio(() => {
  const server = new McpServer(
    { name: "pharm", version: "1.0.0" },
    {
      instructions:
        "Korean medicine data (식약처 허가정보, e약은요, DUR, 회수). For any question about a medicine, or a photo of a medicine box, blister, bottle or prescription bag, or when the user tells something about their own health, load the `pharm` skill and use these tools before answering.",
    },
  )
  server.registerTool(
    "search",
    {
      description:
        "Find Korean medicine products by the name printed on the package. Returns candidates with their seq. Several candidates or a weak match mean the product is not settled yet.",
      inputSchema: fromJsonSchema<{ name: string; company?: string }>({
        type: "object",
        properties: {
          name: { type: "string", description: "Product name with strength if printed, e.g. 타이레놀정 500mg" },
          company: { type: "string", description: "Manufacturer if printed, e.g. 한국얀센" },
        },
        required: ["name"],
      }),
    },
    async (input) => reply(pharm.search(input)),
  )
  server.registerTool(
    "info",
    {
      description:
        "Official information on one product: ingredients, efficacy, usage, cautions, interactions, side effects, DUR rules and recalls.",
      inputSchema: fromJsonSchema<{ seq: string } & PersonArgs>({
        type: "object",
        properties: { seq: { type: "string", description: "Product seq from search" }, ...person },
        required: ["seq"],
      }),
    },
    async (input) =>
      reply(pharm.info(input.seq, input) ?? { error: `No product with seq ${input.seq}. Use search first.` }),
  )
  server.registerTool(
    "check",
    {
      description:
        "Check medicines against each other and against age and pregnancy: duplicate ingredients, DUR contraindications, same drug class, interaction notes. Pass every medicine asked about. The user's recorded medicines, allergies, conditions, age and pregnancy are always added; without products and ingredients it reviews the recorded medicines.",
      inputSchema: fromJsonSchema<CheckInput>({
        type: "object",
        properties: {
          products: { type: "array", items: { type: "string" }, description: "Product seqs from search" },
          ingredients: {
            type: "array",
            items: { type: "string" },
            description: "Ingredient names for medicines known only by ingredient, e.g. 와파린",
          },
          ...person,
        },
      }),
    },
    async (input) => reply(pharm.check(input)),
  )
  if (!health) return server
  server.registerTool(
    "health_get",
    {
      description:
        "Read everything recorded about the user's own health: birth and pregnancy, current and past medicines, allergies, conditions, reviews and notes, with record ids.",
      inputSchema: fromJsonSchema<Record<string, never>>({ type: "object", properties: {} }),
    },
    async () => reply(health.profile()),
  )
  server.registerTool(
    "health_save",
    {
      description:
        "Add a health record about the user, or change one by id. Only what the user said about themselves. Omitted fields keep their value; an empty string clears one. When a medicine is stopped, set ended instead of deleting it.",
      inputSchema: fromJsonSchema<SaveInput>({
        type: "object",
        properties: {
          id: { type: "integer", description: "Record to change; omit to add one" },
          kind: { type: "string", enum: [...KINDS], description: "review: how a medicine worked or felt" },
          name: { type: "string", description: "Medicine, allergen or condition name; for a note, its topic" },
          seq: { type: "string", description: "Product seq from search, once the product is settled" },
          detail: { type: "string", description: "The user's words: dose and times, reaction, effect, feedback" },
          started: { type: "string", description: "YYYY, YYYY-MM or YYYY-MM-DD" },
          ended: { type: "string", description: "Last day taken, or when the condition ended; same formats" },
        },
      }),
    },
    async (input) => {
      if (input.seq && !pharm.hasProduct(input.seq))
        return reply({ error: `No product with seq ${input.seq}. Use search first. Nothing was saved.` })
      const saved = health.save(input)
      return reply({ saved, ...pharm.recognize(saved) })
    },
  )
  server.registerTool(
    "health_person",
    {
      description: "Record the user's birth date and pregnancy. An empty string clears one.",
      inputSchema: fromJsonSchema<PersonInput>({
        type: "object",
        properties: {
          birth: { type: "string", description: "YYYY-MM-DD, or YYYY-MM or YYYY when that is all they gave" },
          pregnancy: { type: "string", enum: [...PREGNANCY, ""] },
        },
      }),
    },
    async (input) => reply(health.setPerson(input)),
  )
  server.registerTool(
    "health_delete",
    {
      description:
        "Permanently delete one health record, when the user asks to remove it or it was wrong. Get the id from health_get.",
      inputSchema: fromJsonSchema<{ id: number }>({
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      }),
    },
    async (input) => reply({ deleted: health.remove(input.id) }),
  )
  return server
})
