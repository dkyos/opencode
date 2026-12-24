import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inAgeRange, normalize, openPharm } from "../domains/pharm/pharm"
import { seedPharm } from "./fixture"

const folder = mkdtempSync(join(tmpdir(), "pharm-"))
const path = join(folder, "pharm.sqlite")
seedPharm(path)

const pharm = openPharm(path)
afterAll(() => {
  pharm.close()
  rmSync(folder, { recursive: true, force: true })
})

const pair = (input: Parameters<typeof pharm.check>[0]) => pharm.check(input).pairs[0]!

describe("search", () => {
  test("finds the name as boxes print it", () => {
    expect(normalize("타이레놀정 500㎎")).toBe(normalize("타이레놀정500밀리그람"))
    expect(pharm.search({ name: "타이레놀정 500mg" }).products[0]).toMatchObject({ seq: "1", match: "strong" })
    expect(pharm.search({ name: "TYLENOL" }).products[0]?.seq).toBe("1")
  })
  test("marks a misread name as weak and returns nothing for an unknown one", () => {
    expect(pharm.search({ name: "타이레눌정500mg" }).products[0]).toMatchObject({ seq: "1", match: "weak" })
    expect(pharm.search({ name: "없는제품이름" }).products).toEqual([])
  })
})

describe("check", () => {
  test("finds a duplicate ingredient and a contraindication", () => {
    expect(pair({ products: ["1", "2"] })).toMatchObject({ verdict: "avoid", findings: [{ kind: "same_ingredient" }] })
    expect(pair({ products: ["3"], ingredients: ["메토트렉세이트"] })).toMatchObject({
      verdict: "avoid",
      findings: [{ kind: "contraindicated", reviewed: true }],
    })
  })
  test("marks draft findings as unreviewed, whichever name the medicine is given by", () => {
    for (const name of ["와파린", "Warfarin"])
      expect(pair({ products: ["3"], ingredients: [name] }).findings).toMatchObject([
        { kind: "interaction", reviewed: false },
      ])
  })
  test("does not apply a rule about a combination to one of its ingredients", () => {
    expect(pair({ products: ["1"], ingredients: ["메토트렉세이트"] }).findings).toEqual([])
  })
  test("never calls a pair without findings safe", () => {
    expect(pair({ products: ["1", "3"] })).toMatchObject({
      verdict: "check",
      note: expect.stringContaining("안전하다는 뜻이 아니며"),
    })
  })
  test("reports medicines it could not check", () => {
    expect(pharm.check({ products: ["4", "404"], ingredients: ["모르는약"] }).unresolved).toEqual([
      "빈정보정",
      "404",
      "모르는약",
    ])
  })
  test("applies age and pregnancy rules only when they are known", () => {
    const cautions = (input: object) =>
      pharm.check({ products: ["1", "3"], ...input }).items.map((item) => item.cautions.map((c) => c.applies))
    expect(cautions({})).toEqual([["unknown"], ["unknown"]])
    expect(cautions({ age: 40, pregnant: false })).toEqual([[], []])
    expect(cautions({ age: 8, pregnant: true })).toEqual([[true], [true]])
  })
})

test("info says when there is no official description, and lists recalls", () => {
  expect(pharm.info("2")).toMatchObject({ guide_missing: expect.any(String), recalls: [{ reason: "품질부적합" }] })
  expect(pharm.info("3")).toMatchObject({ guide: { efficacy: "두통" } })
  expect(pharm.info("404")).toBeUndefined()
})

test.each([
  ["18세 이하", 18, true],
  ["18세 미만", 18, false],
  ["30개월 이하", 2, true],
  ["65세 이상", 65, true],
  ["65세 초과", 65, false],
])("age range %s at %d", (range, age, expected) => expect(inAgeRange(range, age)).toBe(expected))

// Hand-picked risky pairs over the real data: PHARM_DB=<prepharm>/be/data/kms/pharm.sqlite bun test
test.skipIf(!process.env.PHARM_DB)("real data catches the known risky pairs", () => {
  const real = openPharm(process.env.PHARM_DB!)
  const missed = `와파린+이부프로펜 와파린+아스피린 와파린+나프록센 와파린+아세트아미노펜 메토트렉세이트+이부프로펜
    메토트렉세이트+아스피린 케토롤락+이부프로펜 이부프로펜+나프록센 클로피도그렐+이부프로펜 리바록사반+이부프로펜
    로사르탄+이부프로펜 푸로세미드+이부프로펜 리튬+이부프로펜 에스시탈로프람+이부프로펜 설트랄린+덱스트로메토르판
    셀레길린+덱스트로메토르판 셀레길린+슈도에페드린 졸피뎀+독시라민 디곡신+수산화마그네슘 알프라졸람+디펜히드라민`
    .split(/\s+/)
    .filter((names) => !real.check({ ingredients: names.split("+") }).pairs[0]?.findings.length)
  real.close()
  // Known gaps in the source data. A new name here is a regression; one that disappears is progress.
  expect(missed).toEqual([
    "클로피도그렐+이부프로펜",
    "리바록사반+이부프로펜",
    "설트랄린+덱스트로메토르판",
    "졸피뎀+독시라민",
    "디곡신+수산화마그네슘",
  ])
})
