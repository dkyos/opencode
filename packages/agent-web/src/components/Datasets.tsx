import { useCallback, useEffect, useState } from "react"
import type { McpServer } from "@opencode/client"
import { client, errorText, onEvent } from "../api"
import { type Dataset, domainsApi, type Product } from "../domains"

export function DatasetSettings() {
  const [datasets, setDatasets] = useState<Dataset[]>()
  const [servers, setServers] = useState<readonly McpServer[]>([])
  const [error, setError] = useState<string>()

  const loadServers = useCallback(async () => setServers((await client.mcp.list()).data), [])
  useEffect(() => {
    const failed = (err: unknown) => setError(errorText(err))
    domainsApi.list().then(setDatasets, failed)
    loadServers().catch(failed)
    return onEvent((event) => {
      if (event.type.startsWith("mcp.")) loadServers().catch(failed)
    })
  }, [loadServers])

  async function toggle(id: string, on: boolean) {
    setError(undefined)
    try {
      if (on) await client.experimental.mcp.connect({ server: id })
      else await client.experimental.mcp.disconnect({ server: id })
      await loadServers()
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <div className="settings-section">
      <p className="modal-note">에이전트가 답변의 근거로 쓰는 데이터입니다. 관련 질문을 하면 자동으로 찾아봅니다.</p>
      {error ? <div className="error-box">{error}</div> : null}
      {datasets?.length === 0 ? <p className="page-empty">연결된 데이터셋이 없습니다.</p> : null}
      {datasets?.map((dataset) => {
        const on = servers.find((server) => server.name === dataset.id)?.status.status === "connected"
        return (
          <section key={dataset.id} className="data-card">
            <header>
              <span className="data-icon" aria-hidden>
                {dataset.icon}
              </span>
              <div>
                <h3>{dataset.title}</h3>
                <small>
                  <span className={`dot ${on ? "completed" : dataset.ready ? "" : "error"}`} />
                  {!dataset.ready ? "데이터 파일 없음" : on ? "사용 중" : "꺼짐"}
                  {dataset.date ? ` · ${dataset.date} 기준` : ""}
                  {dataset.size ? ` · ${Math.round(dataset.size / 1e6)}MB` : ""}
                </small>
              </div>
              {dataset.ready ? (
                <button className="btn ghost" onClick={() => void toggle(dataset.id, !on)}>
                  {on ? "잠시 끄기" : "켜기"}
                </button>
              ) : null}
            </header>
            <p>{dataset.description}</p>
            {dataset.counts.length ? (
              <dl className="data-counts">
                {dataset.counts.map((count) => (
                  <div key={count.label}>
                    <dt>{count.label}</dt>
                    <dd>{count.value.toLocaleString("ko-KR")}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <ul className="data-notes">
              {dataset.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
              <li>출처: {dataset.sources.join(", ")}</li>
            </ul>
            {dataset.id === "pharm" && dataset.ready ? <ProductSearch /> : null}
          </section>
        )
      })}
      <p className="modal-note">"잠시 끄기"는 프로젝트 밖의 대화에만 적용되고, 서버가 다시 켜지면 원래대로 돌아옵니다.</p>
    </div>
  )
}

function ProductSearch() {
  const [name, setName] = useState("")
  const products = useProductSearch(name)
  return (
    <div className="data-search">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="약 이름으로 데이터 확인 (예: 타이레놀 500mg)"
        aria-label="약 이름으로 데이터 확인"
      />
      {products?.length === 0 ? <p className="page-empty">찾은 제품이 없습니다.</p> : null}
      {products?.length ? (
        <ul>
          {products.map((product) => (
            <li key={product.seq}>
              {product.name}
              <small>{[product.company, product.ingredients.join(", ") || "성분 정보 없음", product.status].filter(Boolean).join(" · ")}</small>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** Products matching what is typed, once typing pauses; undefined while there is nothing to look up. */
export function useProductSearch(name: string) {
  const [products, setProducts] = useState<Product[]>()
  useEffect(() => {
    setProducts(undefined)
    if (name.trim().length < 2) return
    const state = { stale: false }
    const timer = setTimeout(() => {
      domainsApi.search(name).then(
        (found) => state.stale || setProducts(found),
        () => undefined,
      )
    }, 300)
    return () => {
      state.stale = true
      clearTimeout(timer)
    }
  }, [name])
  return products
}
