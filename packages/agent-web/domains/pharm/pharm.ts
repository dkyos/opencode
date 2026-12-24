/**
 * Medicine lookups over pharm.sqlite, which prepharm builds from Korean public drug data (`./run.sh kms` there).
 *
 * Safety findings are joins over that data, never a model's judgement. "Nothing found" is reported as such and never
 * as safe: the DUR lists miss common pairs (warfarin + ibuprofen), and the table that fills the gap is an unreviewed
 * draft, so its findings carry `reviewed: false`.
 *
 * With a health store, every check covers the user's recorded medicines, allergies and conditions in code, so it does
 * not depend on the model remembering to pass them.
 */
import { Database } from "bun:sqlite"
import type { Health, HealthRecord } from "./health"

export const NOTICE = "이 결과는 참고용 제안입니다. 구입하거나 복용하기 전에 반드시 약사와 상담하세요."
const DUR_SOURCE = "식품의약품안전처 DUR 성분정보"

type Product = {
  seq: string
  name: string
  name_en: string | null
  company: string | null
  kind: string
  class: string
  status: string
  image: string | null
}
type Ingredient = { code: string; name: string; base: string; qty: string | null; unit: string | null }
type Dur = {
  kind: string
  dur: string
  mix: string | null
  name: string
  partner: string | null
  partner_mix: string | null
  partner_name: string | null
  detail: string | null
  reason: string | null
  form: string | null
  remark: string | null
}
type Interaction = {
  base: string
  other: string
  via: string
  verdict: "avoid" | "check"
  evidence: string
  example: string
  source: string
  reviewed: string
}

/** One medicine of a check: a product, or an ingredient named without a product. */
type Item = { label: string; seq?: string; bases: string[]; dur: Set<string>; recorded?: boolean }
export type Finding = {
  verdict: "avoid" | "check"
  kind: "same_ingredient" | "contraindicated" | "same_class" | "interaction" | "allergy" | "condition"
  text: string
  source: string
  reviewed: boolean
}
export type CheckInput = {
  products?: string[]
  ingredients?: string[]
  age?: number
  pregnant?: boolean
  someone_else?: boolean
}
type Person = { ages?: number[]; pregnant?: boolean }

/** Allergies people name by family. The members are matched by name stem, which no pharmacist has reviewed. */
const FAMILIES: { name: RegExp; member: RegExp }[] = [
  { name: /페니실린|penicillin/i, member: /실린/ },
  { name: /세파|세팔로|cephalo|cefa/i, member: /^세(파|팔|페|포|푸|프|픽|디)/ },
  { name: /설파|술파|sulfa/i, member: /설파|술파/ },
  {
    name: /소염제|소염진통제|nsaid/i,
    member: /프로펜|나프록센|아스피린|디클로페낙|아세클로페낙|록시캄|콕시브|케토롤락|메페남산|인도메타신/,
  },
]

const UNITS: [RegExp, string][] = [
  [/마이크로그[램람]|㎍|mcg/g, "ug"],
  [/밀리그[램람]|㎎/g, "mg"],
  [/밀리리터|㎖/g, "ml"],
  [/그[램람]/g, "g"],
]

/** Boxes print 500mg where permits say 500밀리그람, and spacing differs, so both sides are compared in this form. */
export function normalize(text: string) {
  return UNITS.reduce(
    (all, [pattern, unit]) => all.replace(pattern, unit),
    text.normalize("NFKC").toLowerCase(),
  ).replace(/[^\p{L}\p{N}.%]/gu, "")
}

/** Whether an age in years falls in a DUR age such as "18세 이하" or "30개월 미만"; undefined when it cannot be read. */
export function inAgeRange(range: string, age: number) {
  const match = range.match(/(\d+)\s*(세|개월|주)\s*(미만|이하|이상|초과)/)
  if (!match) return undefined
  const limit = Number(match[1]) / { 세: 1, 개월: 12, 주: 52 }[match[2] as "세" | "개월" | "주"]
  if (match[3] === "미만") return age < limit
  if (match[3] === "이상") return age >= limit
  // Ages are whole years: someone aged 18 is within "18세 이하" and not yet "18세 초과".
  return match[3] === "이하" ? age <= limit : age > limit
}

const bigrams = (text: string) =>
  new Set(Array.from({ length: Math.max(1, text.length - 1) }, (_, i) => text.slice(i, i + 2)))

function similarity(a: Set<string>, b: Set<string>) {
  const shared = [...a].filter((gram) => b.has(gram)).length
  return (2 * shared) / (a.size + b.size)
}

const unique = <T>(items: T[]) => [...new Map(items.map((item) => [JSON.stringify(item), item])).values()]

export function openPharm(path: string, health?: Health) {
  const db = new Database(path, { readonly: true })
  const dataDate = db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'data_date'").get()?.value
  const products = "SELECT seq, name, name_en, company, kind, class, status, image FROM product"
  const loaded: { index?: ReturnType<typeof readIndex> } = {}
  // Read on the first search: the settings screen mostly needs single products.
  const index = () => (loaded.index ??= readIndex())
  const readIndex = () =>
    db
      .query<Product, []>(products)
      .all()
      .map((product) => {
        const core = normalize(product.name.replace(/\([^()]*\)/g, ""))
        const english = normalize(product.name_en ?? "")
        return {
          product,
          full: normalize(product.name),
          core,
          english,
          company: normalize(product.company ?? ""),
        }
      })
  const productRow = db.query<Product, [string]>(`${products} WHERE seq = ?`)
  const productOf = (seq: string) => productRow.get(seq) ?? undefined
  const ingredientRows = db.query<Ingredient, [string]>(
    "SELECT code, name, base, qty, unit FROM ingredient WHERE seq = ?",
  )
  const durCodes = db.query<{ dur: string }, [string]>("SELECT dur FROM ingredient_dur WHERE code = ?")
  const durRows = db.query<Dur, [string, string]>("SELECT * FROM dur WHERE dur = ? OR partner = ?")
  const interactions = db.query<Interaction, [string, string, string, string]>(
    "SELECT * FROM interaction WHERE (base = ? AND other = ?) OR (base = ? AND other = ?)",
  )
  const guides = db.query<Record<string, string | null>, [string]>("SELECT * FROM guide WHERE seq = ?")
  const recalls = db.query<{ product: string; reason: string; date: string }, [string]>(
    "SELECT product, reason, date FROM recall WHERE seq = ? ORDER BY date DESC",
  )
  const aliases = db.query<{ base: string }, [string]>("SELECT base FROM alias WHERE name = ?")
  // Salts the DUR does not list keep their full name (와파린나트륨), so a longer name counts when none is exact.
  const bases = db.query<{ code: string; base: string }, [string, string]>(
    "SELECT DISTINCT code, base FROM ingredient WHERE base = ? OR base LIKE ? || '%'",
  )

  const summary = (product: Product) => ({
    seq: product.seq,
    name: product.name,
    company: product.company,
    kind: product.kind,
    status: product.status,
    ingredients: [...new Set(ingredientRows.all(product.seq).map((row) => row.name))],
  })

  function search(input: { name: string; company?: string; limit?: number }) {
    const wanted = normalize(input.name)
    if (!wanted) return { data_date: dataDate, products: [] }
    const grams = bigrams(wanted)
    const company = normalize(input.company ?? "")
    const products = index()
      .map((entry) => {
        const contained =
          entry.full.includes(wanted) ||
          (wanted.length > 3 && entry.english.includes(wanted)) ||
          (entry.core.length > 2 && wanted.includes(entry.core))
        const match =
          // Built per search: keeping them for 42,000 products costs over 100 MB in every process.
          Math.max(
            similarity(grams, bigrams(entry.core)),
            entry.english ? similarity(grams, bigrams(entry.english)) : 0,
          ) + (contained ? 0.5 : 0)
        const maker = company && entry.company && (entry.company.includes(company) || company.includes(entry.company))
        return {
          entry,
          match,
          contained,
          score: match + (maker ? 0.3 : 0) + (entry.product.status === "정상" ? 0.05 : 0),
        }
      })
      .filter((row) => row.match >= 0.45)
      .sort((a, b) => b.score - a.score || a.entry.core.length - b.entry.core.length)
      .slice(0, input.limit ?? 8)
      .map((row) => ({ ...summary(row.entry.product), match: row.contained ? "strong" : "weak" }))
    return { data_date: dataDate, products }
  }

  function info(seq: string, person: Omit<CheckInput, "products" | "ingredients"> = {}) {
    const product = productOf(seq)
    if (!product) return undefined
    const ingredients = ingredientRows.all(seq)
    const guide = guides.get(seq)
    const own = itemOf(product)
    const checked = check({ ...person, products: [seq] })
    return {
      must_say: checked.must_say,
      for_you: { pairs: checked.pairs, items: checked.items, you: checked.you },
      ...product,
      ingredients: ingredients.map((row) => ({
        name: row.name,
        amount: [row.qty, row.unit].filter(Boolean).join(" "),
      })),
      guide: guide && { ...guide, seq: undefined, source: "식품의약품안전처 의약품개요정보(e약은요)" },
      ...(guide
        ? {}
        : { guide_missing: "공식 설명 자료(e약은요)에 없는 제품입니다. 효능·용법은 이 데이터로 확인할 수 없습니다." }),
      dur: unique(
        ownRules(own).map((row) => ({
          kind: row.kind,
          ingredient: row.name,
          detail: row.detail,
          reason: row.reason,
          form: row.form,
        })),
      ),
      recalls: recalls.all(seq),
      data_date: dataDate,
      notice: NOTICE,
    }
  }

  function itemOf(product: Product): Item {
    const rows = ingredientRows.all(product.seq)
    return {
      label: product.name,
      seq: product.seq,
      bases: [...new Set(rows.map((row) => row.base))],
      dur: new Set(rows.flatMap((row) => durCodes.all(row.code).map((d) => d.dur))),
    }
  }

  function ingredientItem(name: string): Item | undefined {
    const plain = name.normalize("NFKC").trim().toLowerCase()
    const key = aliases.get(plain)?.base ?? plain.replace(/\s/g, "")
    if (key.length < 2) return undefined
    const rows = bases.all(key, key.replace(/[%_]/g, ""))
    const exact = rows.filter((row) => row.base === key)
    const used = exact.length ? exact : rows
    if (!used.length) return undefined
    return {
      label: name,
      bases: [...new Set(used.map((row) => row.base))],
      dur: new Set(used.flatMap((row) => durCodes.all(row.code).map((d) => d.dur))),
    }
  }

  /** The medicine a health record means; undefined when neither its seq nor its name resolves to an ingredient. */
  function recordItem(record: HealthRecord): Item | undefined {
    const product = productOf(record.seq ?? "")
    const item = product ? itemOf(product) : ingredientItem(record.name)
    return item?.bases.length ? { ...item, recorded: true } : undefined
  }

  /** What checks use a medicine, allergy or review as; undefined when its ingredients are unknown. */
  function checkedAs(record: HealthRecord) {
    if (record.kind === "condition" || record.kind === "note") return undefined
    const item = recordItem(record)
    if (item) return item.bases
    if (record.kind === "allergy" && FAMILIES.some((family) => family.name.test(record.name)))
      return [`${record.name} 계열 (약사 미검수)`]
    return undefined
  }

  /** Tells right after saving whether checks can use the record, while the user is there to name the product. */
  function recognize(record: HealthRecord) {
    if (record.kind === "condition" || record.kind === "note") return {}
    const checked_as = checkedAs(record)
    if (checked_as) return { checked_as }
    return {
      not_checkable: "성분을 알 수 없어 확인에 쓰이지 못합니다. 정확한 제품이나 성분을 물어 seq 또는 이름을 고치세요.",
      candidates: search({ name: record.name, limit: 5 }).products,
    }
  }

  const has = (item: Item, code: string, mix: string | null) =>
    item.dur.has(code) && (mix?.split(",").every((other) => item.dur.has(other)) ?? true)

  /** DUR rows about one medicine on its own: age, pregnancy, elderly, dose, period. */
  const ownRules = (item: Item) =>
    [...item.dur]
      .flatMap((code) => durRows.all(code, code))
      .filter((row) => row.kind !== "pairs" && row.kind !== "duplicate" && has(item, row.dur, row.mix))

  const groups = (item: Item) =>
    new Set(
      [...item.dur]
        .flatMap((code) => durRows.all(code, code))
        .flatMap((row) => (row.kind === "duplicate" && item.dur.has(row.dur) && row.detail ? [row.detail] : [])),
    )

  /** Leaflet sentences that name something, e.g. a condition the user has. */
  function leafletMentions(item: Item, name: string) {
    const guide = guides.get(item.seq ?? "")
    const wanted = normalize(name)
    // Leaflets write 당뇨, 당뇨병 and 당뇨병 환자 alike.
    const short = wanted.replace(/(질환|병|증)$/, "")
    const stem = short.length > 1 ? short : wanted
    if (!guide || stem.length < 2) return []
    return [guide.warning, guide.caution, guide.interaction]
      .flatMap((text) => (text ?? "").split(/(?<=[다오]\.)\s*|\n+/))
      .filter((sentence) => normalize(sentence).includes(stem))
  }

  /** The leaflet's age limit ("만 12세 미만") when it tells people of this age not to take the medicine. */
  function tooYoung(item: Item, person: Person) {
    const guide = guides.get(item.seq ?? "")
    if (!guide || !person.ages) return undefined
    return [guide.warning, guide.caution]
      .flatMap((text) => (text ?? "").split(/(?<=[다오]\.)\s*|\n+/))
      .filter((sentence) => /(복용|사용|투여)하지 마십시오/.test(sentence))
      .flatMap((sentence) => sentence.match(/(만\s*)?\d+\s*(세|개월)\s*(미만|이하)/g) ?? [])
      .find((limit) => person.ages!.some((age) => inAgeRange(limit, age)))
  }

  /** What a medicine means for this person's allergies and conditions. */
  function personal(item: Item, allergies: HealthRecord[], conditions: HealthRecord[]): Finding[] {
    const quote = (kind: "allergy" | "condition", record: HealthRecord) =>
      leafletMentions(item, record.name).map((sentence) => ({
        verdict: "check" as const,
        kind,
        text: `기록된 ${kind === "allergy" ? "알레르기" : "질환"}(${record.name}) 관련 설명서 문장: "${sentence}"`,
        source: "식품의약품안전처 의약품개요정보(e약은요)",
        reviewed: true,
      }))
    return unique<Finding>([
      ...allergies.flatMap((record) => {
        const allergen = recordItem(record)
        const shared = allergen
          ? item.bases.filter((base) => allergen.bases.some((x) => x.startsWith(base) || base.startsWith(x)))
          : []
        const sameDur = allergen && [...allergen.dur].some((code) => item.dur.has(code))
        if (shared.length || sameDur)
          return [
            {
              verdict: "avoid" as const,
              kind: "allergy" as const,
              text: `알레르기로 기록된 ${record.name}의 성분(${(shared.length ? shared : item.bases).join(", ")})이 들어 있습니다.`,
              source: "건강기록, 의약품 제품 허가정보",
              reviewed: true,
            },
          ]
        const other = allergen ? groups(allergen) : new Set<string>()
        const related = [
          ...[...groups(item)].filter((group) => other.has(group)).map((group) => `같은 효능군(${group.trim()})`),
          ...FAMILIES.filter((family) => family.name.test(record.name))
            .flatMap((family) => item.bases.filter((base) => family.member.test(base)))
            .map((base) => `같은 계열로 보이는 성분(${base})`),
        ]
        return [
          ...related.map((what) => ({
            verdict: "avoid" as const,
            kind: "allergy" as const,
            text: `알레르기로 기록된 ${record.name}: ${what}입니다.`,
            source: "건강기록, 이름과 효능군으로 추정",
            reviewed: false,
          })),
          ...quote("allergy", record),
        ]
      }),
      ...conditions.flatMap((record) => quote("condition", record)),
    ])
  }

  function compare(a: Item, b: Item): Finding[] {
    const rows = [...a.dur].flatMap((code) => durRows.all(code, code))
    const other = groups(b)
    return unique<Finding>([
      ...a.bases
        .filter((base) => b.bases.includes(base))
        .map((base) => ({
          verdict: "avoid" as const,
          kind: "same_ingredient" as const,
          text: `${base} 성분이 겹칩니다.`,
          source: "의약품 제품 허가정보",
          reviewed: true,
        })),
      ...rows
        .filter(
          (row) =>
            row.kind === "pairs" &&
            row.partner &&
            ((has(a, row.dur, row.mix) && has(b, row.partner, row.partner_mix)) ||
              (has(b, row.dur, row.mix) && has(a, row.partner, row.partner_mix))),
        )
        .map((row) => ({
          verdict: "avoid" as const,
          kind: "contraindicated" as const,
          text: `${row.name} + ${row.partner_name}: 병용금기. ${row.reason ?? ""}`.trim(),
          source: DUR_SOURCE,
          reviewed: true,
        })),
      ...[...groups(a)]
        .filter((group) => other.has(group))
        .map((group) => ({
          verdict: "check" as const,
          kind: "same_class" as const,
          text: `같은 효능군(${group.trim()})이 겹칩니다.`,
          source: DUR_SOURCE,
          reviewed: true,
        })),
      ...a.bases
        .flatMap((x) => b.bases.flatMap((y) => interactions.all(x, y, y, x)))
        .map((row) => ({
          verdict: row.verdict,
          kind: "interaction" as const,
          text: `${row.base} + ${row.other} (${row.via}): "${row.evidence}" (${row.example} 설명서)`,
          source: row.source,
          reviewed: row.reviewed !== "",
        })),
    ])
  }

  function check(input: CheckInput) {
    const profile = input.someone_else ? undefined : health?.profile()
    const person: Person = {
      ages: input.age === undefined ? profile?.person.ages : [input.age],
      pregnant:
        input.pregnant ??
        (profile?.person.pregnancy === undefined ? undefined : profile.person.pregnancy === "pregnant"),
    }
    const unresolved: string[] = []
    const resolve = (key: string, item: Item | undefined) => {
      if (item && item.bases.length) return [item]
      unresolved.push(key)
      return []
    }
    const asked = [
      ...[...new Set(input.products ?? [])].flatMap((seq) => {
        const product = productOf(seq)
        return resolve(product?.name ?? seq, product && itemOf(product))
      }),
      ...[...new Set(input.ingredients ?? [])].flatMap((name) => resolve(name, ingredientItem(name))),
    ]
    const isAsked = (item: Item) =>
      asked.some((other) => (item.seq ? item.seq === other.seq : normalize(item.label) === normalize(other.label)))
    const recorded = (profile?.medicines ?? [])
      .flatMap((record) => resolve(record.name, recordItem(record)))
      .filter((item) => !isAsked(item))
    const items: Item[] = [...asked, ...recorded]
    const allergies = profile?.allergies ?? []
    const conditions = profile?.conditions ?? []
    const pairs = items.flatMap((a, i) =>
      items.slice(i + 1).flatMap((b) => {
        const findings = compare(a, b)
        // Recorded medicines among themselves are only worth reporting when something was found.
        if (!findings.length && asked.length && a.recorded && b.recorded) return []
        return {
          a: a.label,
          b: b.label,
          verdict: findings.some((finding) => finding.verdict === "avoid") ? ("avoid" as const) : ("check" as const),
          findings,
          ...(findings.length
            ? {}
            : { note: "이 데이터에서 찾은 근거가 없습니다. 안전하다는 뜻이 아니며 약사 확인이 필요합니다." }),
        }
      }),
    )
    const details = items.map((item) => ({
      name: item.label,
      ingredients: item.bases,
      ...(item.recorded ? { recorded: true } : {}),
      ...(profile ? { for_you: personal(item, allergies, conditions), your_records: related(item, profile) } : {}),
      too_young: tooYoung(item, person),
      // What the leaflet says about other medicines, for pairs the tables miss.
      leaflet_interactions: item.seq ? (guides.get(item.seq)?.interaction ?? null) : null,
      not_in_dur: item.dur.size === 0,
      cautions: unique(
        ownRules(item).flatMap((row) => {
          const applies = appliesTo(row, person)
          if (applies === false || row.kind === "dose" || row.kind === "period") return []
          return [
            {
              kind: row.kind,
              ingredient: row.name,
              detail: row.detail,
              reason: row.reason,
              form: row.form,
              applies: applies ?? "unknown",
            },
          ]
        }),
      ),
      recalls: item.seq ? recalls.all(item.seq) : [],
    }))
    const unchecked = allergies
      .filter((record) => !recordItem(record) && !FAMILIES.some((family) => family.name.test(record.name)))
      .map((record) => record.name)
    return {
      must_say: mustSay(pairs, details, unresolved, unchecked),
      pairs,
      items: details,
      unresolved,
      ...(profile
        ? {
            you: {
              ...profile.person,
              allergies: allergies.map((record) => ({ name: record.name, detail: record.detail })),
              conditions: conditions.map((record) => ({ name: record.name, detail: record.detail })),
            },
            unchecked_allergies: unchecked,
          }
        : {}),
      data_date: dataDate,
      notice: NOTICE,
    }
  }

  /** The user's own reviews and past use of the same product or ingredient. */
  function related(item: Item, profile: ReturnType<Health["profile"]>) {
    return [...profile.reviews, ...profile.past_medicines].filter((record) =>
      (record.seq && record.seq === item.seq) || normalize(item.label).includes(normalize(record.name))
        ? true
        : (recordItem(record)?.bases.some((base) => item.bases.includes(base)) ?? false),
    )
  }

  return {
    search,
    info,
    check,
    checkedAs,
    recognize,
    hasProduct: (seq: string) => productOf(seq) !== undefined,
    close: () => db.close(),
  }
}

type Checked = {
  pairs: { a: string; b: string; findings: Finding[] }[]
  details: {
    name: string
    for_you?: Finding[]
    too_young?: string
    cautions: {
      kind: string
      ingredient: string
      detail: string | null
      form: string | null
      applies: true | string
    }[]
    recalls: { reason: string }[]
  }[]
}

/**
 * The warnings nobody may miss, as finished sentences. The web UI shows them itself (src/turns.ts): fast models drop
 * findings and the unreviewed mark even when told to copy them.
 */
function mustSay(pairs: Checked["pairs"], details: Checked["details"], unresolved: string[], unchecked: string[]) {
  const short = (name: string) => name.replace(/\([^()]*\)/g, "").trim()
  const mark = (finding: Finding) => (finding.reviewed ? "" : " (약사 미검수)")
  return [
    ...details.flatMap((item) => [
      ...(item.for_you ?? [])
        .filter((finding) => finding.kind === "allergy")
        .map((finding) => `⚠️ ${short(item.name)}: ${finding.text}${mark(finding)}`),
      ...(item.too_young ? [`⚠️ ${short(item.name)}: 설명서에 ${item.too_young}은 복용하지 말라고 적혀 있어요.`] : []),
      ...(item.recalls[0] ? [`⚠️ ${short(item.name)}: 회수 이력이 있어요 (${item.recalls[0].reason}).`] : []),
    ]),
    ...pairs.flatMap((pair) => {
      const worst =
        pair.findings.find((finding) => finding.verdict === "avoid" && finding.reviewed) ??
        pair.findings.find((finding) => finding.verdict === "avoid") ??
        pair.findings[0]
      if (!worst) return []
      const why = worst.kind === "interaction" ? "설명서에 병용 주의 문구가 있어요" : worst.text.replace(/\.$/, "")
      const advice = worst.verdict === "avoid" ? "함께 복용하지 마세요" : "함께 복용하기 전에 의사나 약사와 상의하세요"
      return [`⚠️ ${short(pair.a)} + ${short(pair.b)}: ${advice}. ${why}.${mark(worst)}`]
    }),
    ...details.flatMap((item) => [
      ...(item.for_you ?? [])
        .filter((finding) => finding.kind === "condition")
        .slice(0, 1)
        .map((finding) => `⚠️ ${short(item.name)}: ${finding.text}`),
      ...item.cautions
        .filter((caution) => caution.applies === true)
        .map((caution) => {
          const what = `${CAUTIONS[caution.kind] ?? "주의"} 성분(${caution.ingredient})`
          const detail = caution.detail ? ` (${caution.detail})` : ""
          // The data does not say which form a product is, so a rule for some forms stays conditional.
          return caution.form
            ? `⚠️ ${short(item.name)}: ${caution.form} 제형이면 ${what}이에요.${detail}`
            : `⚠️ ${short(item.name)}: ${what}이에요.${detail}`
        }),
    ]),
    ...unresolved.map((name) => `ℹ️ ${name}: 데이터에서 성분을 찾지 못해 확인하지 못했어요.`),
    ...unchecked.map((name) => `ℹ️ ${name} 알레르기: 성분과 비교하지 못했어요.`),
  ].filter((line, index, all) => all.indexOf(line) === index)
}

const CAUTIONS: Record<string, string> = { age: "연령 금기", elderly: "노인 주의", pregnancy: "임부 금기" }

/** Whether a DUR rule concerns this person; undefined when the age or pregnancy it depends on is not known. */
function appliesTo(row: Dur, person: Person) {
  if (row.kind === "pregnancy") return person.pregnant
  const answers = new Set(person.ages?.map((age) => appliesAt(row, age)))
  // A birth year alone allows two ages; when they disagree the rule stays open.
  return answers.size === 1 ? [...answers][0] : undefined
}

function appliesAt(row: Dur, age: number) {
  if (row.kind === "elderly") return age >= 65
  if (row.kind === "age" && row.detail) return inAgeRange(row.detail, age)
  return undefined
}
