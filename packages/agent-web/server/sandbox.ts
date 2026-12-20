// Artifact preview page. The UI frames /sandbox with sandbox="allow-scripts" (no allow-same-origin) and posts the
// HTML to render. The CSP sandbox directive gives it an opaque origin even if opened directly, so artifact code
// never reaches this origin or its API. Served by the gateway, and by Vite in development.
export const SANDBOX_PAGE = `<!doctype html><html><head><meta charset="utf-8"><script>
addEventListener("message", function (e) {
  if (e.source !== parent || !e.data || typeof e.data.html !== "string") return
  document.open(); document.write(e.data.html); document.close()
})
parent.postMessage({ ready: true }, "*")
</script></head><body></body></html>`

export const SANDBOX_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "sandbox allow-scripts allow-popups allow-forms allow-modals; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-cache",
}
