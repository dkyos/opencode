import { useEffect, useState } from "react"
import type { ModelInfo } from "@opencode/client"
import type { Rate } from "../../server/rate"
import { EXAMPLE, money, priceOf, times, type Price } from "../prices"

type Row = { model: ModelInfo; price: Price }

/** What each model costs in won, drawn on one scale so that the bars compare across models. */
export function PriceSettings({ models, auto, onReload }: {
  models: ModelInfo[]
  /** The models Auto picks from: "provider/model". */
  auto: string[]
  /** Reads the models again; false when that failed. */
  onReload: () => Promise<boolean>
}) {
  const [rate, setRate] = useState<Rate>()
  const [status, setStatus] = useState<"loading" | "ready" | "refreshing">("loading")
  const [failure, setFailure] = useState<string>()
  const [checked, setChecked] = useState<Date>()

  useEffect(() => {
    let stale = false
    void askRate("GET").then((next) => {
      if (stale) return
      setRate(next)
      setStatus("ready")
      if (!next) setFailure("환율을 받지 못해 달러로 표시해요.")
    })
    return () => {
      stale = true
    }
  }, [])

  async function refresh() {
    setStatus("refreshing")
    setFailure(undefined)
    const [next, listed] = await Promise.all([askRate("POST"), onReload()])
    if (next) setRate(next)
    if (next && listed) setChecked(new Date())
    const missing = [...(listed ? [] : ["모델 가격"]), ...(next ? [] : ["환율"])]
    if (missing.length) setFailure(`${missing.join("과 ")}을 새로 받지 못했어요. 잠시 뒤 다시 시도해 주세요.`)
    setStatus("ready")
  }

  const krw = rate?.krw
  const real = models.filter((model) => model.id !== "auto")
  const rows = real
    .flatMap((model): Row[] => {
      const price = priceOf(model)
      return price ? [{ model, price }] : []
    })
    .toSorted((a, b) => a.price.example - b.price.example)
  const unknown = real.filter((model) => !priceOf(model))
  const picks = rows.filter((row) => auto.includes(`${row.model.providerID}/${row.model.id}`))
  const top = Math.max(...rows.flatMap((row) => [row.price.input, row.price.output]))

  return (
    <div className="settings-section">
      <div className="prices-head">
        <p className="modal-note">
          토큰 100만 개당 가격
          {rate ? ` · 1달러 ${money(1, krw)} (${rate.date})` : ""}
          {checked ? ` · ${checked.toLocaleTimeString("ko-KR", { timeStyle: "short" })} 확인` : ""}
        </p>
        <button className="btn ghost" disabled={status !== "ready"} onClick={() => void refresh()}>
          {status === "refreshing" ? "받는 중…" : "가격 최신화"}
        </button>
      </div>
      {failure ? <div className="error-box">{failure}</div> : null}
      {status === "loading" ? <p className="modal-note">불러오는 중…</p> : null}
      {status !== "loading" ? (
        <>
          <div className="price-legend" aria-hidden>
            <span className="price-key input" /> 입력 (보내는 글)
            <span className="price-key output" /> 출력 (답변)
          </div>
          <ul className="connector-list prices">
            {picks.length > 1 ? (
              <li>
                <div className="price-name">
                  <strong>Auto</strong>
                  <span>
                    호출 1번 약 {money(picks[0].price.example, krw)}~{money(picks[picks.length - 1].price.example, krw)}
                  </span>
                </div>
                <small>단계마다 {picks.map((row) => row.model.name).join(", ")} 중에서 고르고, 고른 모델의 가격으로 계산돼요.</small>
              </li>
            ) : null}
            {rows.map(({ model, price }) => (
              <li key={`${model.providerID}/${model.id}`}>
                <div className="price-name">
                  <strong>{model.name}</strong>
                  <span>
                    호출 1번 약 {money(price.example, krw)} · {times(price.example / rows[0].price.example)}
                  </span>
                </div>
                <Bar kind="input" label="입력" usd={price.input} top={top} krw={krw} />
                <Bar kind="output" label="출력" usd={price.output} top={top} krw={krw} />
                {price.cacheRead > 0 || price.long.length ? (
                  <small>
                    {[
                      ...(price.cacheRead > 0 ? [`다시 읽는 입력(캐시) ${money(price.cacheRead, krw)}`] : []),
                      ...price.long.map(
                        (tier) =>
                          `입력이 ${tier.size.toLocaleString("ko-KR")}토큰을 넘으면 입력 ${money(tier.input, krw)}, 출력 ${money(tier.output, krw)}`,
                      ),
                    ].join(" · ")}
                  </small>
                ) : null}
              </li>
            ))}
            {unknown.map((model) => (
              <li key={`${model.providerID}/${model.id}`}>
                <div className="price-name">
                  <strong>{model.name}</strong>
                  <span>무료이거나 등록된 가격이 없어요</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="modal-note">
        호출 1번은 입력 {EXAMPLE.input.toLocaleString("ko-KR")}토큰, 출력 {EXAMPLE.output.toLocaleString("ko-KR")}토큰을 쓴 예시예요. 작업
        하나에 여러 번 호출할 수 있어요. 실제 청구액은 세금과 결제일 환율에 따라 달라져요.
      </p>
    </div>
  )
}

function Bar({ kind, label, usd, top, krw }: { kind: "input" | "output"; label: string; usd: number; top: number; krw: number | undefined }) {
  return (
    <div className="price-row" title={`${label} 100만 토큰: ${money(usd, krw)} (${money(usd, undefined)})`}>
      <span>{label}</span>
      <div className="price-track">
        <div className={`price-bar ${kind}`} style={{ "--share": usd / top } as React.CSSProperties} />
        <span className="price-value">{money(usd, krw)}</span>
      </div>
    </div>
  )
}

const askRate = (method: "GET" | "POST"): Promise<Rate | undefined> =>
  fetch("/agent-api/rate", { method }).then(
    (res) => (res.ok && res.headers.get("content-type")?.includes("json") ? res.json() : undefined),
    () => undefined,
  )
