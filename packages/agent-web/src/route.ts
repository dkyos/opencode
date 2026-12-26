import { useCallback, useEffect, useState } from "react"

/** The pages besides chats and projects, and what they are called. */
export const PAGES = {
  projects: "프로젝트",
  duties: "업무 에이전트",
  flows: "반복 업무",
  memory: "기억",
  styles: "답변 스타일",
} as const
export type Page = keyof typeof PAGES

/** #/s/<session>, #/p/<project>, #/<page>, or the new-chat screen. */
export type Route = { session?: string; project?: string; page?: Page }

function readRoute(): Route {
  const hash = window.location.hash
  const session = hash.match(/^#\/s\/([^/?#]+)/)
  if (session) return { session: decodeURIComponent(session[1]!) }
  const project = hash.match(/^#\/p\/([^/?#]+)/)
  if (project) return { project: decodeURIComponent(project[1]!) }
  return { page: (Object.keys(PAGES) as Page[]).find((page) => hash.startsWith(`#/${page}`)) }
}

export const openPage = (page: Page) => void (window.location.hash = `#/${page}`)

export function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const onHash = () => setRoute(readRoute())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  const go = useCallback((id?: string) => {
    window.location.hash = id ? `#/s/${encodeURIComponent(id)}` : "#/"
  }, [])
  const goProject = useCallback((id?: string) => {
    if (!id) return openPage("projects")
    window.location.hash = `#/p/${encodeURIComponent(id)}`
  }, [])
  return [route, go, goProject] as const
}
