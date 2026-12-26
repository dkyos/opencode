/** What the gateway refuses and what it tells browsers to refuse. */

/**
 * Browsers label every request with its initiator. The sign-in cookie rides along on any request to this host, and the
 * gateway adds the server credential, so writes from another site (or a sandboxed preview frame) must be refused. So must
 * a form that a page sends by itself: the app only ever writes with fetch, while a reply could have brought the form.
 */
export function unwanted(req: Request) {
  if (req.method === "GET" || req.method === "HEAD") return false
  if (req.headers.get("sec-fetch-mode") === "navigate") return true
  const site = req.headers.get("sec-fetch-site")
  return site !== null && site !== "same-origin" && site !== "none"
}

export const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}
