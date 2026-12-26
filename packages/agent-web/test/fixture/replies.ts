/** Runs in the browser for sanitize.test.ts. */
import DOMPurify from "dompurify"
import { renderMarkdown } from "../../src/markdown"
import { sanitizer } from "../../src/sanitize"

const sanitize = sanitizer(DOMPurify)
Object.assign(window, { shown: (text: string) => sanitize(renderMarkdown(text)).trim() })
