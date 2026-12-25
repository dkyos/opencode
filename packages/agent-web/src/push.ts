const API = "/agent-api/push"

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window

async function post(path: string, subscription: PushSubscription) {
  const res = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(subscription),
  })
  const data = (await res.json().catch(() => ({}))) as { on?: boolean; error?: string }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()

/** On only if both this browser and the server hold the subscription. */
export async function pushOn() {
  const subscription = await current()
  return Boolean(subscription && Notification.permission === "granted" && (await post("status", subscription)).on)
}

export async function enablePush() {
  // First, while the tap still counts as the user's: browsers refuse to ask later.
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("브라우저 설정에서 이 사이트의 알림을 허용해 주세요.")
  const { key } = (await (await fetch(API)).json().catch(() => ({}))) as { key?: string }
  if (!key) throw new Error("이 서버에서는 알림을 쓸 수 없어요.")
  await navigator.serviceWorker.register("/sw.js")
  const { pushManager } = await navigator.serviceWorker.ready
  const options = { userVisibleOnly: true, applicationServerKey: key }
  const subscription = await pushManager.subscribe(options).catch(async () => {
    // Left over from another server key: that subscription can no longer be used.
    await (await pushManager.getSubscription())?.unsubscribe()
    return pushManager.subscribe(options)
  })
  await post("on", subscription)
}

export async function disablePush() {
  const subscription = await current()
  if (!subscription) return
  await post("off", subscription)
  await subscription.unsubscribe()
}

export async function testPush() {
  const subscription = await current()
  if (subscription) await post("test", subscription)
}

/** Answers the service worker: which conversation is open, and to show the one of a clicked notification. */
export function followNotifications() {
  if (!("serviceWorker" in navigator)) return
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (Object(event.data).where) return event.ports[0]?.postMessage(location.hash)
    const target = String(Object(event.data).open ?? "")
    if (URL.canParse(target) && new URL(target).origin === location.origin) location.hash = new URL(target).hash
  })
}
