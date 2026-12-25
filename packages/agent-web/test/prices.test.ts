import { expect, test } from "bun:test"
import { money, times } from "../src/prices"
import { createRate } from "../server/rate"

test("won are rounded by size, and dollars stand in without a rate", () => {
  expect(money(15, 1334.75)).toBe("₩20,021")
  expect(money(0.002, 1334.75)).toBe("₩2.7")
  expect(money(0.09, undefined)).toBe("$0.09")
  expect([times(1), times(2.51), times(26.4)]).toEqual(["최저가", "최저가의 2.5배", "최저가의 26배"])
})

test("the rate is kept, asked for again on request, and survives an outage", async () => {
  let krw: number | undefined = 1300
  let asked = 0
  const source = Bun.serve({
    port: 0,
    fetch: () => {
      asked++
      return krw ? Response.json({ date: "2026-12-24", rates: { KRW: krw } }) : new Response("down", { status: 500 })
    },
  })
  const rate = createRate(source.url.href)
  const ask = async (method: string) => {
    const res = await rate(new Request("http://x/agent-api/rate", { method }))
    return res.ok ? (await res.json()).krw : res.status
  }
  expect([await ask("GET"), await ask("GET"), asked]).toEqual([1300, 1300, 1])
  krw = 1400
  expect([await ask("GET"), await ask("POST"), await ask("GET")]).toEqual([1300, 1400, 1400])
  krw = undefined
  expect([await ask("POST"), await ask("GET")]).toEqual([502, 1400])
  await source.stop(true)
})
