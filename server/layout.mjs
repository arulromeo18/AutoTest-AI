import { readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { parse, serialize } from 'parse5'

// Rebuild a static document. No repository JavaScript, user profile, file URLs,
// iframes or interactive navigation are needed for a screenshot of a layout.
export function snapshotSource(source) {
  const doc = parse(source)
  const queue = [doc]
  const excluded = new Set([
    'base',
    'script',
    'noscript',
    'object',
    'embed',
    'iframe',
    'frame',
    'frameset',
    'template',
    'svg',
    'math',
    'video',
    'audio',
    'source',
    'portal',
    'fencedframe',
  ])
  let visible = false
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i]
    if (i > 20000) return
    if (n.nodeName === '#text' && n.value.trim() && !['title', 'style'].includes(n.parentNode?.tagName))
      visible = true
    if (!n.childNodes) continue
    n.childNodes = n.childNodes.filter((node) => {
      const t = node.tagName
      if (!t) return node.nodeName !== '#comment'
      if (excluded.has(t)) return false
      const attr = (name) => node.attrs.find((a) => a.name === name)?.value?.toLowerCase()
      if (t === 'link' && attr('rel') !== 'stylesheet') return false
      if (t === 'meta' && attr('name') !== 'viewport') return false
      node.attrs = node.attrs.filter(
        (a) =>
          /^(class|style|id|dir|hidden|lang|title|alt|width|height|type|name|placeholder|content|role|data-[\w-]+)$/.test(
            a.name,
          ) ||
          (t === 'img' && a.name === 'src') ||
          (t === 'link' && ['href', 'rel', 'media'].includes(a.name)),
      )
      return true
    })
    queue.push(...n.childNodes)
  }
  if (!visible) return
  try {
    return serialize(doc)
  } catch {
    return
  }
}

export async function checkLayout({ root, signal }, launcher) {
  if (process.env.AUTOTEST_RUNNER === 'docker' || process.env.AUTOTEST_LAYOUT === 'off') return []
  const file = join(root, 'index.html')
  const info = await stat(file).catch(() => null)
  if (!info?.isFile() || info.size > 524288) return []
  const source = snapshotSource(await readFile(file, 'utf8'))
  if (!source) return []
  const origin = 'https://layout.invalid'
  const csp =
    "sandbox; default-src 'none'; style-src 'unsafe-inline' https://layout.invalid; img-src https://layout.invalid; form-action 'none'; base-uri 'none'"
  const types = {
    '.css': 'text/css',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
  }
  let browser
  const close = () => browser?.close().catch(() => {})
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(22000)])
  try {
    const chromium = launcher || (await import('playwright-core')).chromium
    const executablePath = process.env.AUTOTEST_CHROME
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      timeout: 9000,
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'],
    })
    deadline.throwIfAborted()
    deadline.addEventListener('abort', close, { once: true })
    const results = []
    for (const [device, width, height] of [
      ['Desktop', 1366, 768],
      ['Mobile', 390, 844],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        javaScriptEnabled: false,
        serviceWorkers: 'block',
        acceptDownloads: false,
        offline: true,
      })
      const page = await context.newPage()
      let blocked = 0,
        budget = 12 * 1024 * 1024,
        count = 0
      await context.route('**/*', async (route) => {
        try {
          const { origin: site, pathname } = new URL(route.request().url())
          if (site !== origin || ++count > 100) throw Error()
          if (pathname === '/' && count === 1)
            return await route.fulfill({
              body: source,
              contentType: 'text/html; charset=utf-8',
              headers: { 'Content-Security-Policy': csp },
            })
          const parts = decodeURIComponent(pathname.slice(1)).split('/')
          if (parts.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) throw Error()
          const contentType = types[extname(parts.at(-1)).toLowerCase()]
          if (!contentType) throw Error()
          const path = join(root, ...parts)
          const stats = await stat(path)
          if (!stats.isFile() || stats.size > 3 * 1024 * 1024 || (budget -= stats.size) < 0) throw Error()
          await route.fulfill({ body: await readFile(path), contentType })
        } catch {
          blocked++
          await route.abort().catch(() => {})
        }
      })
      await page.goto(origin + '/', { timeout: 6000 })
      const state = await page.evaluate(() => ({
        overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        visible: !!document.body?.innerText.trim(),
      }))
      const shot = await page.screenshot({ type: 'jpeg', quality: 54, timeout: 2500 }).catch(() => null)
      const issue = state.overflow > 2
      results.push({
        id: 'layout-' + device.toLowerCase(),
        category: 'experience',
        title: device + ' layout preview',
        status: !state.visible ? 'skip' : issue ? 'warn' : 'pass',
        summary:
          (!state.visible
            ? 'No readable content appeared.'
            : issue
              ? `Content extends ${state.overflow}px beyond the ${width}px screen.`
              : `The page fits a ${width}px screen.`) +
          ' This preview uses static HTML and local styles only.',
        ...(issue
          ? {
              impact: 'Visitors may need to scroll sideways.',
              fix: 'Check for fixed-width elements and wide images. Verify the result with scripts and all assets loaded.',
            }
          : {}),
        evidence: [
          {
            file: 'index.html',
            detail: `${width} × ${height} viewport. Scripts and external assets disabled. ${blocked} local requests unavailable.`,
          },
        ],
        ...(shot && shot.length < 145000
          ? { screenshot: 'data:image/jpeg;base64,' + shot.toString('base64') }
          : {}),
      })
      await context.close()
    }
    return results
  } catch (err) {
    if (process.env.AUTOTEST_FIXTURE_CHROME) console.error(err.message)
    signal.throwIfAborted()
    return [
      {
        id: 'layout-unavailable',
        category: 'experience',
        title: 'Layout preview',
        status: 'skip',
        summary: 'The static preview needs a local Chrome installation with browser sandboxing available.',
      },
    ]
  } finally {
    deadline.removeEventListener('abort', close)
    await close()
  }
}
