import { useState } from "react"
import type { Source } from "../sources"

const COLORS = ["#c2611f", "#8f7a10", "#1f8a8a", "#3f8a4f", "#b8433f", "#b2478a", "#2f6fc4", "#7a55c0"]
const color = (site: string) => COLORS[[...site].reduce((sum, char) => sum + char.charCodeAt(0), 0) % COLORS.length]

/** The site's initial, not its icon: fetching icons would tell those sites (or an icon service) what was asked. */
const Tile = ({ site }: { site: string }) => (
  <span className="source-tile" style={{ background: color(site) }} aria-hidden>
    {site[0]?.toUpperCase()}
  </span>
)

export function SourcesChip({ sources }: { sources: Source[] }) {
  const [open, setOpen] = useState(false)
  const sites = [...new Set(sources.map((source) => source.site))].slice(0, 3)
  return (
    <div className="sources">
      <button className="sources-chip" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="source-tiles">
          {sites.map((site) => (
            <Tile key={site} site={site} />
          ))}
        </span>
        출처 {sources.length}개
      </button>
      {open ? (
        <div className="sources-list">
          <p>답변하면서 찾아본 웹페이지예요.</p>
          {sources.map((source) => (
            <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer">
              <Tile site={source.site} />
              <span>
                {source.title}
                <small>{source.site}</small>
              </span>
            </a>
          ))}
        </div>
      ) : null}
    </div>
  )
}
