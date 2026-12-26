/** What a page that is still empty suggests to begin with. */
export const Starters = <T extends { name: string }>({ title, items, about, onPick }: {
  title: string
  items: T[]
  about: (item: T) => string
  onPick: (item: T) => void
}) => (
  <>
    <h2 className="flow-head">{title}</h2>
    <div className="project-grid">
      {items.map((item) => (
        <article key={item.name} className="project-card style-card">
          <header>
            <span className="project-name">{item.name}</span>
          </header>
          <p className="style-prompt">{about(item)}</p>
          <footer>
            <button className="btn ghost" onClick={() => onPick(item)}>
              살펴보기
            </button>
          </footer>
        </article>
      ))}
    </div>
  </>
)
