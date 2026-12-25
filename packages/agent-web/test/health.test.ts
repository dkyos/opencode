import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agesOn, type Health, openHealth } from "../domains/pharm/health"
import { openPharm } from "../domains/pharm/pharm"
import { domainConfig } from "../server/domains"
import { seedPharm } from "./fixture"

const folder = mkdtempSync(join(tmpdir(), "health-"))
const data = join(folder, "pharm.sqlite")
seedPharm(data)
const clock = { today: "2026-12-24" }
const opened: { close: () => void }[] = []
let health: Health
let pharm: ReturnType<typeof openPharm>
beforeEach(() => {
  clock.today = "2026-12-24"
  health = openHealth(join(folder, `${opened.length}`, "health.db"), () => clock.today)
  pharm = openPharm(data, health)
  opened.push(health, pharm)
})
afterAll(() => {
  opened.forEach((item) => item.close())
  rmSync(folder, { recursive: true, force: true })
})

describe("records", () => {
  test("keeps one record per current medicine and a new one after it was stopped", () => {
    const first = health.save({ kind: "medicine", name: "와파린", detail: "아침 1정" })
    expect(health.save({ kind: "medicine", name: "와파린", started: "2025" })).toMatchObject({
      id: first.id,
      detail: "아침 1정",
      started: "2025",
    })
    health.save({ id: first.id, ended: "2026-11-30" })
    expect(health.save({ kind: "medicine", name: "와파린" }).id).not.toBe(first.id)
    expect(health.profile()).toMatchObject({ medicines: [{ ended: null }], past_medicines: [{ id: first.id }] })
  })
  test("counts a partly known end date as current until it is over", () => {
    health.save({ kind: "medicine", name: "와파린", ended: "2026-12" })
    expect(health.profile().medicines).toHaveLength(1)
    clock.today = "2027-01-01"
    expect(health.profile().medicines).toHaveLength(0)
  })
  test("clears a field, deletes a record, and rejects bad input", () => {
    const { id } = health.save({ kind: "condition", name: "천식", detail: "어릴 때" })
    expect(health.save({ id, detail: "" }).detail).toBeNull()
    expect(health.remove(id).name).toBe("천식")
    expect(() => health.remove(id)).toThrow("No health record")
    expect(() => health.save({ kind: "medicine", name: "약", started: "작년" })).toThrow("Invalid date")
    expect(() => health.save({ name: "약" })).toThrow("kind and name")
  })
  test("asks about pregnancy again once the answer is stale", () => {
    health.setPerson({ pregnancy: "not_pregnant" })
    expect(health.person().pregnancy).toBe("not_pregnant")
    clock.today = "2027-02-01"
    expect(health.person().pregnancy).toBeUndefined()
  })
  test.each([
    ["1960-12-25", [65]],
    ["1960-12-24", [66]],
    ["1960-12", [65, 66]],
    ["1960-11", [66]],
    ["1960", [65, 66]],
  ])("age of someone born %s", (birth, ages) => expect(agesOn(birth, clock.today)).toEqual(ages))
  test("is readable by the owner only and copied whole by the gateway's backup", () => {
    const path = join(folder, "backup", "health.db")
    const store = openHealth(path)
    store.save({ kind: "note", name: "메모" })
    const copy = join(folder, "copy.db")
    const db = new Database(path)
    db.run("VACUUM INTO ?", [copy])
    db.close()
    store.close()
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const restored = openHealth(copy)
    expect(restored.profile().notes).toHaveLength(1)
    restored.close()
  })
})

describe("check with records", () => {
  test("a renamed medicine is no longer checked as the product it was", () => {
    const { id } = health.save({ kind: "medicine", name: "타이레놀", seq: "1" })
    expect(health.save({ id, name: "타이레놀", detail: "아침" })).toMatchObject({ seq: "1" })
    expect(health.save({ id, name: "와파린" })).toMatchObject({ name: "와파린", seq: null })
    expect(pharm.check({ products: ["3"] }).pairs).toMatchObject([{ b: "와파린", findings: [{ kind: "interaction" }] }])
  })
  test("words the warnings an answer may not leave out", () => {
    health.save({ kind: "medicine", name: "와파린" })
    health.save({ kind: "allergy", name: "소염진통제" })
    health.save({ kind: "allergy", name: "땅콩" })
    health.setPerson({ pregnancy: "pregnant" })
    const said = pharm.check({ products: ["2", "3"], ingredients: ["모르는약"] }).must_say
    expect(said).toEqual([
      expect.stringMatching(/게보린정: 회수 이력/),
      expect.stringMatching(/부루펜정.*알레르기로 기록된 소염진통제.*\(약사 미검수\)$/),
      expect.stringMatching(/부루펜정.* \+ 와파린: .*상의하세요.*\(약사 미검수\)$/),
      expect.stringMatching(/부루펜정.*임부 금기 성분\(이부프로펜\)/),
      expect.stringMatching(/^ℹ️ 모르는약/),
      expect.stringMatching(/^ℹ️ 땅콩 알레르기/),
    ])
    expect(pharm.info("3")?.must_say).toHaveLength(4)
  })
  test("adds the medicines being taken, without being asked", () => {
    health.save({ kind: "medicine", name: "와파린" })
    health.save({ kind: "medicine", name: "게보린정", seq: "2", ended: "2020" })
    const result = pharm.check({ products: ["3"] })
    expect(result.items.map((item) => item.name)).toEqual(["부루펜정200밀리그램(이부프로펜)", "와파린"])
    expect(result.pairs).toMatchObject([{ b: "와파린", findings: [{ kind: "interaction", reviewed: false }] }])
    expect(pharm.info("3")?.for_you?.pairs).toHaveLength(1)
  })
  test("reviews the recorded medicines on their own, and does not pair one with itself", () => {
    health.save({ kind: "medicine", name: "타이레놀", seq: "1" })
    health.save({ kind: "medicine", name: "게보린", seq: "2" })
    expect(pharm.check({}).pairs).toMatchObject([{ verdict: "avoid", findings: [{ kind: "same_ingredient" }] }])
    expect(pharm.check({ products: ["1"] }).items).toHaveLength(2)
  })
  test("says when the leaflet rules the medicine out for the age asked about", () => {
    const said = (age: number) => pharm.info("3", { age, someone_else: true })?.must_say
    expect(said(7)).toEqual(["⚠️ 부루펜정200밀리그램: 설명서에 만 12세 미만은 복용하지 말라고 적혀 있어요."])
    expect(said(12)).toEqual([])
  })
  test("leaves the records out for someone else", () => {
    health.save({ kind: "medicine", name: "와파린" })
    health.setPerson({ birth: "1950" })
    const result = pharm.check({ products: ["1"], someone_else: true })
    expect(result.items).toHaveLength(1)
    expect(result.you).toBeUndefined()
    expect(result.items[0]!.cautions[0]!.applies).toBe("unknown")
  })
  test("finds an allergen by ingredient, by family as unreviewed, and names what it could not check", () => {
    health.save({ kind: "allergy", name: "게보린", seq: "2" })
    health.save({ kind: "allergy", name: "소염진통제" })
    health.save({ kind: "allergy", name: "땅콩" })
    const result = pharm.check({ products: ["1", "3"] })
    expect(result.items.map((item) => item.for_you)).toMatchObject([
      [{ verdict: "avoid", kind: "allergy", reviewed: true }],
      [{ verdict: "avoid", kind: "allergy", reviewed: false }],
    ])
    expect(result.unchecked_allergies).toEqual(["땅콩"])
  })
  test("quotes the leaflet about a recorded condition", () => {
    health.save({ kind: "condition", name: "신장병" })
    expect(pharm.check({ products: ["3"] }).items[0]!.for_you).toMatchObject([
      { kind: "condition", text: expect.stringContaining("신장질환 환자는 상의하십시오.") },
    ])
  })
  test("uses age and pregnancy, and keeps a rule open when the birth year allows both", () => {
    const applies = () => pharm.check({ products: ["1", "3"] }).items.map((item) => item.cautions.map((c) => c.applies))
    health.setPerson({ birth: "2014", pregnancy: "pregnant" })
    expect(applies()).toEqual([["unknown"], [true]])
    health.setPerson({ birth: "2015", pregnancy: "not_applicable" })
    expect(applies()).toEqual([[true], []])
  })
  test("returns the user's own reviews of the same ingredient", () => {
    health.save({ kind: "review", name: "게보린", seq: "2", detail: "속이 쓰렸음" })
    expect(pharm.check({ products: ["1"] }).items[0]!.your_records).toMatchObject([{ detail: "속이 쓰렸음" }])
  })
  test("asks to settle a review saved by brand name, which still shows for that brand", () => {
    const saved = health.save({ kind: "review", name: "게보린" })
    expect(pharm.recognize(saved)).toMatchObject({ candidates: [{ seq: "2" }] })
    expect(pharm.check({ products: ["2"] }).items[0]!.your_records).toHaveLength(1)
  })
  test("reports a recorded medicine it cannot resolve, at saving and at checking", () => {
    const saved = health.save({ kind: "medicine", name: "타이레놀" })
    expect(pharm.recognize(saved)).toMatchObject({ not_checkable: expect.any(String), candidates: [{ seq: "1" }] })
    expect(pharm.check({ products: ["3"] }).unresolved).toEqual(["타이레놀"])
  })
})

test("packs get the health database in the state directory", () => {
  expect(domainConfig(join(import.meta.dir, "../domains"), folder, "/state").mcp.servers.pharm?.environment).toEqual({
    PHARM_DB: data,
    HEALTH_DB: "/state/health.db",
  })
})
