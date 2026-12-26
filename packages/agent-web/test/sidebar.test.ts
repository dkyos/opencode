import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { chromium, type Browser, type Page } from "playwright-core"

const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find(existsSync)

describe.skipIf(!CHROME)("the sidebar in the browser", () => {
  let browser: Browser
  let page: Page
  const files = new Map<string, Blob>()
  const app = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname
      const file = files.get(path)
      if (file) return new Response(file)
      // The addresses in the footer, which only an app for many people has.
      if (path !== "/") return Response.json({ user: { connections: "https://admin.example/connections", members: "https://admin.example" } })
      return new Response('<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>', {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    },
  })

  beforeAll(async () => {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, "fixture/sidebar.tsx"), join(import.meta.dir, "../src/styles.css")],
      target: "browser",
      external: ["*.woff2"],
    })
    for (const file of built.outputs) if (/\.(js|css)$/.test(file.path)) files.set(file.path.endsWith(".js") ? "/app.js" : "/app.css", file)
    browser = await chromium.launch({ executablePath: CHROME })
    page = await browser.newPage()
    await page.goto(app.url.href)
    await page.getByText("관리자").waitFor()
  }, 30_000)
  afterAll(async () => {
    await browser?.close()
    await app.stop(true)
  })

  // A phone with the bars of its browser, one with the keyboard open, and a low window on a computer.
  for (const [width, height] of [[375, 553], [390, 664], [390, 380], [1200, 420]] as const)
    test(`nothing is squeezed or covered at ${width}x${height}`, async () => {
      await page.setViewportSize({ width, height })
      const seen = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
        const last = ".history-group:last-child .history-item:last-child"
        document.querySelector(last)!.scrollIntoView()
        return {
          heights: [...new Set([...document.querySelectorAll(".new-chat")].map((e) => e.getBoundingClientRect().height))],
          footer: box(".sidebar-footer").bottom <= innerHeight,
          last: box(last).top >= box(".sidebar-top").bottom && box(last).bottom <= box(".sidebar-footer").top,
        }
      })
      expect(seen).toEqual({ heights: [width > 768 ? 38 : 44], footer: true, last: true })
    })
})
