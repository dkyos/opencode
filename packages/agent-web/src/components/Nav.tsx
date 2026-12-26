import type { ReactNode } from "react"
import { PAGES, type Page, type Route } from "../route"

const ICONS: Record<Page, ReactNode> = {
  projects: (
    <path d="M3 5.5A1.5 1.5 0 014.5 4H8l1.5 2h6A1.5 1.5 0 0117 7.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  ),
  duties: (
    <path d="M10 9.5a3 3 0 100-6 3 3 0 000 6zM4 16.5c.5-3 2.8-4.5 6-4.5s5.5 1.5 6 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  ),
  flows: (
    <path d="M3.5 5.5l1.3 1.3L7 4.5M3.5 14l1.3 1.3L7 13M10 6h6.5M10 14.5h6.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  ),
  memory: (
    <path d="M5.5 3.5h9v13L10 13.3l-4.5 3.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  ),
  styles: (
    <path d="M12.8 4.2l3 3L7.5 15.5l-3.7.7.7-3.7zM11 6l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  ),
}

const Badge = ({ count }: { count: number }) =>
  count ? (
    <span className="nav-badge" aria-label={`확인할 일 ${count}개`}>
      {count}
    </span>
  ) : null

/** The pages besides the chats, with how much waits for the user on them. */
export const Nav = ({ route, waits, onOpen }: { route: Route; waits: { [page in Page]?: number }; onOpen: (page: Page) => void }) =>
  (Object.keys(PAGES) as Page[]).map((page) => (
    <button
      key={page}
      className={`new-chat secondary${route.page === page || (page === "projects" && route.project) ? " active" : ""}`}
      onClick={() => onOpen(page)}
      title={PAGES[page]}
    >
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
        {ICONS[page]}
      </svg>
      <span>{PAGES[page]}</span>
      <Badge count={waits[page] ?? 0} />
    </button>
  ))
