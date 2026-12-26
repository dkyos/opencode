import { expect, test } from "bun:test"
import { firestore, newestFirst, sqlite, type Backend } from "../src/store"

// Firestore itself is tested against its emulator: FIRESTORE_EMULATOR_HOST=127.0.0.1:8099 bun test
const host = process.env.FIRESTORE_EMULATOR_HOST
const backends: [string, () => Backend][] = [
  ["sqlite", () => sqlite(":memory:")],
  ...(host
    ? [
        [
          "firestore",
          () =>
            firestore({ project: "test", database: "(default)", host: `http://${host}`, token: async () => "owner" }),
        ] as [string, () => Backend],
      ]
    : []),
]

for (const [name, make] of backends)
  test(`${name}: a change wins only over the version it was made from`, async () => {
    const store = make()
    const place = `t${crypto.randomUUID().replaceAll("-", "")}`
    expect(await store.get(place, "a")).toBeUndefined()
    expect(await store.put(place, "a", "1", { version: null, expires: Date.now() + 60_000 })).toBe(true)
    expect(await store.put(place, "a", "2", { version: null })).toBe(false)
    const { version } = (await store.get(place, "a"))!
    const tries = await Promise.all(["x", "y", "z"].map((text) => store.put(place, "a", text, { version })))
    expect(tries.filter(Boolean)).toHaveLength(1)
    expect(await store.put(place, "gone", "1", { version })).toBe(false)
    expect(await store.put(place, "a", "3", {})).toBe(true)
    expect((await store.get(place, "a"))?.sealed).toBe("3")
    await store.remove(place, "a")
    await store.remove(place, "a")
    expect(await store.get(place, "a")).toBeUndefined()

    const ids = [1000, 3000, 2000].map((at) => newestFirst(at))
    for (const id of ids) await store.put(place, id, id, { version: null })
    expect((await store.list(place, 2)).map((item) => item.id)).toEqual([ids[1]!, ids[2]!])
    expect(await store.list(`${place}none`, 2)).toEqual([])
  })
