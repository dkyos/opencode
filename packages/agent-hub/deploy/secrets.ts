/** Makes the hub's keys in Secret Manager, those that are not there yet. None is written to a file or shown. */
import { randomBytes } from "node:crypto"
import { createKeys, newKey } from "../src/keys"

const project = process.argv[2]
if (!project) throw new Error("usage: bun secrets.ts <project>")

const exists = async (name: string) => {
  const { exitCode, stderr } = await Bun.$`gcloud secrets describe ${name} --project=${project} --format=none`
    .quiet()
    .nothrow()
  if (exitCode === 0) return true
  // Anything but "not there" must not lead to a new key.
  if (stderr.toString().includes("NOT_FOUND")) return false
  throw new Error(stderr.toString())
}
const create = async (name: string, value: string) => {
  await Bun.$`gcloud secrets create ${name} --data-file=- --project=${project} --format=none < ${Buffer.from(value)}`.quiet()
  console.log(`✓ secret ${name}`)
}

// The two belong together: one without the other must be looked at by a person.
const [signs, open] = [await exists("hub--SIGN_KEY"), await exists("hub--PUBLIC_KEY")]
if (signs !== open) throw new Error("only one of hub--SIGN_KEY and hub--PUBLIC_KEY exists")
if (!signs) {
  const key = await newKey()
  await create("hub--SIGN_KEY", key)
  await create("hub--PUBLIC_KEY", (await createKeys(key)).open)
}
// Without the store keys nothing in the databases can be read any more, so they are never replaced.
for (const [name, encoding] of [
  ["hub--STORE_KEY", "base64"],
  ["connect--MASTER_KEY", "base64"],
  ["hub--SERVICE_KEY", "base64url"],
] as const)
  if (!(await exists(name))) await create(name, randomBytes(32).toString(encoding))
