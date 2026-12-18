// Sent over stdin to the local browser image. Keep all dependencies inside this function.
export async function browserProbe({ chromium }, root) {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const origin = 'https://autotest.invalid'
  const mime = {
    html: 'text/html',
    htm: 'text/html',
    js: 'text/javascript',
    mjs: 'text/javascript',
    css: 'text/css',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    avif: 'image/avif',
    json: 'application/json',
    woff2: 'font/woff2',
    woff: 'font/woff',
    ico: 'image/x-icon',
  }
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] })
  const report = {}
  try {
    for (const [name, width, height] of [
      ['desktop', 1280, 800],
      ['mobile', 390, 844],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        serviceWorkers: 'block',
        acceptDownloads: false,
      })
      const page = await context.newPage()
      let errors = 0,
        blocked = 0,
        served = 0,
        requests = 0
      page.on('pageerror', () => {
        errors++
      })
      page.setDefaultTimeout(5000)
      await context.route('**/*', async (route) => {
        try {
          const req = route.request()
          const url = new URL(req.url())
          if (url.origin !== origin || req.method() !== 'GET' || ++requests > 500) throw Error()
          const local = decodeURIComponent(url.pathname)
          const file = await fs.realpath(
            path.resolve(root, '.' + local + (local.endsWith('/') ? 'index.html' : '')),
          )
          if (!file.startsWith(root + path.sep)) throw Error()
          const info = await fs.stat(file)
          served += info.size
          if (!info.isFile() || info.size > 8 * 1024 * 1024 || served > 64 * 1024 * 1024) throw Error()
          const ext = path.extname(file).slice(1).toLowerCase()
          await route.fulfill({
            body: await fs.readFile(file),
            contentType: mime[ext] || 'application/octet-stream',
          })
        } catch {
          blocked++
          await route.abort().catch(() => {})
        }
      })
      await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 9000 })
      await page.waitForTimeout(500)
      const readPage = () =>
        page.evaluate(() => ({
          visible: Boolean(
            document.body?.innerText.trim() ||
            document.querySelector('input:not([type=hidden]),button,img,canvas,video,svg')?.getClientRects()
              .length,
          ),
          overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        }))
      const state = await readPage()
      const shot = await page
        .screenshot({ type: 'jpeg', quality: 50, animations: 'disabled' })
        .catch(() => null)
      report[name] = {
        ...state,
        width,
        errors,
        blocked,
        screenshot: shot && shot.length <= 140000 ? shot.toString('base64') : null,
      }
      if (name === 'desktop') {
        const links = page.locator('a[href]:visible:not([download]):not([target="_blank"])')
        const length = Math.min(await links.count(), 20)
        for (let i = 0; i < length; i++) {
          const link = links.nth(i)
          const destination = new URL(await link.evaluate((a) => a.href), page.url())
          if (
            destination.origin !== origin ||
            destination.pathname === '/' ||
            !/\/(?:[^/]*\.html?)?$/i.test(destination.pathname)
          )
            continue
          report.link = { path: destination.pathname.slice(0, 240), ok: false }
          try {
            await link.click()
            await page.waitForURL(destination.href, { waitUntil: 'domcontentloaded' })
            report.link.ok = (await readPage()).visible
          } catch {
            /* Capture navigation failures as an unsuccessful click. */
          }
          break
        }
      }
      await context.close()
    }
    return report
  } finally {
    await browser.close()
  }
}
