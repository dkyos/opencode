import { useCallback, useEffect, useState } from "react"
import { agentApi, whileShown } from "./agentApi"
import { errorText } from "./api"

/** One of the gateway's lists: loaded, kept fresh while the page is shown, and changed by calls below its path. */
export function useAgentData<T>(name: string, going: (data: T) => boolean) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  /** Whether it worked. */
  const run = useCallback(
    async (path = "", method = "GET", body?: object) => {
      setBusy(true)
      setError(undefined)
      try {
        setData(await agentApi<T>(`${name}${path}`, method, body))
        return true
      } catch (err) {
        setError(errorText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [name],
  )
  useEffect(() => void run(), [run])
  const often = Boolean(data && going(data))
  useEffect(
    () => whileShown(() => void agentApi<T>(name).then(setData, () => {}), often ? 3000 : 20_000),
    [name, often],
  )
  return { data, setData, error, setError, busy, setBusy, run }
}
