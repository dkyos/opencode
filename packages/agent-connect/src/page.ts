/** Plain pages without scripts, shared with the hub (packages/agent-hub). */
import { css } from "./style"

export type Html = { html: string }
export const raw = (text: string): Html => ({ html: text })
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
export type Part = string | number | Html | Part[]
const render = (part: Part): string =>
  Array.isArray(part) ? part.map(render).join("") : typeof part === "object" ? part.html : escape(String(part))
/** Everything put in is escaped, unless it is html itself. */
export const html = (strings: TemplateStringsArray, ...parts: Part[]): Html =>
  raw(strings.reduce((all, text, i) => all + render(parts[i - 1]!) + text))

/** Shows characters that would hide or turn around what is really sent. */
export const visible = (text: string) =>
  text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0]|[\u{e0000}-\u{e007f}]/gu,
    (char) => `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`,
  )

export const post = (action: string, label: string) =>
  html`<form method="post" action="${action}"><button class="plain">${label}</button></form>`
export const time = (at: number) =>
  new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" })
export const to = (location: string) => new Response(null, { status: 303, headers: { location } })

export function pageOf(nav: Html, title: string, body: Html, status = 200, style = "") {
  const text = html`<!doctype html>
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>${title}</title>
        <style>
          ${raw(css + style)}
        </style>
      </head>
      <body>
        <nav>${nav}</nav>
        <main>
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`
  return new Response(text.html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cross-origin-opener-policy": "same-origin",
    },
  })
}
