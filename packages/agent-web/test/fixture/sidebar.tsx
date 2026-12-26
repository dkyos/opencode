import { createRoot } from "react-dom/client"
import { Elsewhere, Nav } from "../../src/components/Nav"
import { Sidebar } from "../../src/components/Sidebar"
import { useMobile } from "../../src/useMobile"

const nothing = () => {}
const now = Date.now()
const sessions = Array.from({ length: 30 }, (_, i) => ({ id: `ses_${i}`, title: `대화 ${i}`, time: { created: now, updated: now } }))

function Page() {
  return (
    <div className="app">
      <Sidebar
        open
        mobile={useMobile()}
        sessions={sessions as unknown as Parameters<typeof Sidebar>[0]["sessions"]}
        current={undefined}
        onSelect={nothing}
        onNew={nothing}
        onToggle={nothing}
        onDelete={nothing}
        onRename={nothing}
        onExport={nothing}
        extra={<Nav route={{}} waits={{}} onOpen={nothing} />}
        footer={
          <>
            <Elsewhere />
            <button className="new-chat secondary">
              <svg width="18" height="18" />
              <span>설정</span>
            </button>
          </>
        }
      />
    </div>
  )
}

createRoot(document.getElementById("root")!).render(<Page />)
