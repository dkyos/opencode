import { useEffect, useState } from "react"

const MOBILE = "(max-width: 768px)"
export const isMobile = () => window.matchMedia(MOBILE).matches

export function useMobile() {
  const [match, setMatch] = useState(isMobile)
  useEffect(() => {
    const list = window.matchMedia(MOBILE)
    const onChange = () => setMatch(list.matches)
    list.addEventListener("change", onChange)
    return () => list.removeEventListener("change", onChange)
  }, [])
  return match
}
