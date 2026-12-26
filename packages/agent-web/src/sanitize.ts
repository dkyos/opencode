import type { Config, DOMPurify } from "dompurify"

/**
 * Replies may repeat what a web page or a file told the agent. A form in one would be sent from this page, with the user's
 * sign-in, so nothing that sends or asks for input gets through. Buttons stay: the code blocks have them.
 */
const OPTIONS: Config = {
  FORBID_TAGS: ["form", "select", "option", "optgroup", "textarea", "datalist", "fieldset"],
  FORBID_ATTR: ["action", "method", "enctype", "form", "formaction", "formmethod", "formenctype", "formtarget"],
}

export function sanitizer(purify: DOMPurify) {
  purify.addHook("uponSanitizeElement", (node, data) => {
    // The checkbox of a task list is the only input Markdown makes.
    if (data.tagName === "input" && (node as Element).getAttribute("type") !== "checkbox") node.parentNode?.removeChild(node)
  })
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "BUTTON") node.setAttribute("type", "button")
    // Links from model output open in a new tab and never get the opener.
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank")
      node.setAttribute("rel", "noopener noreferrer")
    }
  })
  return (html: string) => purify.sanitize(html, OPTIONS)
}
