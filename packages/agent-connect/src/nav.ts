/** The links on top of every page of the address that the gateway and the hub's pages (packages/agent-hub) share. */
import { html } from "./page"

const CONNECT = { "/connections": "연결" }
const ADMIN = { "/": "현황", "/people": "구성원", "/data": "데이터", "/audit": "기록", "/settings": "설정" }

/** Only links: every page checks for itself who may see it. */
export const nav = (options: { admin: boolean; app: string; title: string }) =>
  html`${Object.entries({ ...CONNECT, ...(options.admin ? ADMIN : {}) }).map(
      ([path, name]) => html`<a href="${path}" ${name === options.title ? html`aria-current="page"` : ""}>${name}</a>`,
    )}<a href="${options.app}">에이전트로 가기</a>`

export const NAV_STYLE = `
nav{gap:4px 20px;flex-wrap:wrap;justify-content:flex-start}nav a{padding:6px 0}nav a:last-child{margin-left:auto;font-weight:400}nav [aria-current]{text-decoration:underline;text-underline-offset:6px}
@media(max-width:560px){nav a:last-child{margin-left:0}}
`
