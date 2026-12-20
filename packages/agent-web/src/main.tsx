import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css"
import "@fontsource-variable/source-serif-4/index.css"
import "./styles.css"
import { applyFont, savedFont } from "./font"

applyFont(savedFont())

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
