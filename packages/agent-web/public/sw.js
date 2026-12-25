// Notifications only: no caching, so a deploy is visible at once.
addEventListener("install", () => skipWaiting())
addEventListener("activate", (event) => event.waitUntil(clients.claim()))

addEventListener("push", (event) => {
  const message = event.data?.json() ?? {}
  event.waitUntil(
    (async () => {
      const windows = await clients.matchAll({ type: "window", includeUncontrolled: true })
      // Already looking at that conversation. (Browsers allow silence only while a page of this site is visible.)
      const visible = windows.filter((page) => page.visibilityState === "visible")
      if (message.session && (await Promise.all(visible.map(hashOf))).includes(`#/s/${message.session}`)) return
      await registration.showNotification("Agent", {
        body: message.body ?? "새 소식이 있어요",
        icon: "/icon-192.png",
        tag: message.session ?? "agent",
        renotify: true,
        data: { session: message.session },
      })
    })(),
  )
})

/** Where a page is now: its `url` here stays the one it was opened with. No answer in time counts as elsewhere. */
function hashOf(page) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = (event) => resolve(event.data)
    setTimeout(resolve, 500)
    page.postMessage({ where: true }, [port2])
  })
}

addEventListener("notificationclick", (event) => {
  event.notification.close()
  const session = event.notification.data?.session
  const url = new URL(session ? `/#/s/${encodeURIComponent(session)}` : "/", location.origin).href
  event.waitUntil(
    (async () => {
      const [page] = await clients.matchAll({ type: "window", includeUncontrolled: true })
      if (!page) return clients.openWindow(url)
      await page.focus()
      // The page follows its own address; navigating the client would reload it.
      page.postMessage({ open: url })
    })(),
  )
})
