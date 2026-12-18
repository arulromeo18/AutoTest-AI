import { chromium } from 'playwright-core'
import { readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { discover, prepareSite } from './frontend.mjs'
import { startBackend } from './backend.mjs'
import { pathParts, SetupError } from './deps.mjs'
import { runJourneys } from './journeys.mjs'

const origin = 'https://app.invalid'
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}
const headers = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; sandbox allow-scripts allow-same-origin allow-forms",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'X-Content-Type-Options': 'nosniff',
}
// The origin is synthetic. No HTTP listener, filesystem URL or network fallback.
export async function serve(site, pathname, document) {
  if (pathname === '/' || pathname === '/index.html') return { body: site.html, contentType: mime['.html'] }
  if (site.virtual.has(pathname))
    return { body: Buffer.from(site.virtual.get(pathname)), contentType: mime[extname(pathname)] }
  const parts = pathParts(decodeURIComponent(pathname.slice(1)).replace(/\/$/, ''))
  if (!parts || parts.some((p) => p.startsWith('.') || p.toLowerCase() === 'node_modules')) return
  const paths = [parts]
  if (document && !extname(parts.at(-1)))
    paths.push([...parts, 'index.html'], [...parts.slice(0, -1), parts.at(-1) + '.html'])
  for (const p of paths) {
    const contentType = mime[extname(p.at(-1)).toLowerCase()]
    if (!contentType) continue
    for (const base of ['public', '']) {
      const file = join(site.dir, base, ...p)
      const info = await stat(file).catch(() => null)
      if (info?.isFile() && info.size <= 8 * 1024 ** 2) return { body: await readFile(file), contentType }
    }
  }
  if (site.spa && document && !extname(pathname)) return { body: site.html, contentType: mime['.html'] }
}

export async function browse({ site, backend = {}, pages, signal, onProgress, retest }) {
  signal.throwIfAborted()
  const executablePath = process.env.AUTOTEST_CHROME || process.env.AUTOTEST_FIXTURE_CHROME
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    timeout: 13000,
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions',
      '--disable-notifications',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--js-flags=--max-old-space-size=256',
    ],
  })
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(51000)])
  const close = () => browser.close().catch(() => {})
  deadline.addEventListener('abort', close, { once: true })
  const unavailable = new Set()
  let blocked = 0
  const newPage = async (viewport) => {
    deadline.throwIfAborted()
    const context = await browser.newContext({
      viewport,
      offline: true,
      serviceWorkers: 'block',
      permissions: [],
      acceptDownloads: false,
    })
    let calls = 0,
      bytes = 0
    await context.routeWebSocket('**/*', (ws) => ws.close())
    await context.route('**/*', async (route) => {
      try {
        const req = route.request()
        const url = new URL(req.url())
        if (++calls > 280 || deadline.aborted) throw Error()
        if (url.origin !== origin || req.method() !== 'GET') {
          blocked++
          throw Error()
        }
        let response
        if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
          if (!backend.request) {
            unavailable.add(url.pathname.slice(0, 120))
            response = {
              status: 503,
              body: '{"error":"Test backend unavailable"}',
              contentType: mime['.json'],
            }
          } else response = await backend.request({ method: 'GET', path: url.pathname + url.search })
        } else response = await serve(site, url.pathname, req.isNavigationRequest())
        if (!response) response = { status: 404, body: 'Page not found', contentType: 'text/plain' }
        bytes += Buffer.byteLength(response.body)
        if (bytes > 48 * 1024 ** 2) throw Error()
        await route.fulfill({ ...response, headers })
      } catch {
        await route.abort().catch(() => {})
      }
    })
    const page = await context.newPage()
    context.on('page', (p) => {
      if (p !== page) void p.close().catch(() => {})
    })
    page.on('dialog', (d) => d.dismiss().catch(() => {}))
    return page
  }
  try {
    const result = await runJourneys({ newPage, origin, pages, signal: deadline, onProgress, retest })
    if (blocked || unavailable.size)
      result.checks.push({
        id: 'live-network',
        category: 'testing',
        title: 'Connections outside the test',
        status: 'skip',
        summary: [
          blocked && `The sandbox blocked ${blocked} external or non-read requests.`,
          unavailable.size &&
            `${unavailable.size} local API ${unavailable.size === 1 ? 'path was' : 'paths were'} unavailable.`,
          'Features relying on these connections need separate verification.',
        ]
          .filter(Boolean)
          .join(' '),
      })
    for (const check of result.checks) check.site = site.rel || '.'
    return result.checks
  } finally {
    deadline.removeEventListener('abort', close)
    await close()
  }
}

export async function runLive({ root, signal, pages = [], onProgress = () => {}, retest }) {
  if (process.env.AUTOTEST_LIVE === 'off') return []
  const checks = []
  const skip = (id, title, summary) =>
    checks.push({ id, category: 'testing', title, status: 'skip', summary })
  let backend,
    stage = 'build'
  const step = (a, b) => (pct, message) => onProgress(a + ((b - a) * pct) / 100, message)
  try {
    onProgress(0, 'Finding web apps and API servers')
    const [candidate, ...rest] = await discover(root, signal)
    let site
    if (candidate) {
      try {
        site = await prepareSite({ candidate, signal, progress: step(2, 40) })
        checks.push({
          id: 'live-build',
          category: 'testing',
          title: 'Prepare the website',
          status: site.styleNote ? 'warn' : 'pass',
          summary:
            site.styleNote ||
            (site.spa
              ? `Built the browser app with ${site.packages} locked packages. Repository build scripts were not run.`
              : 'Found a static homepage for the isolated browser.'),
          evidence: [
            { file: (site.rel ? site.rel + '/' : '') + 'index.html', detail: 'Selected entry point' },
          ],
        })
        if (rest.length)
          skip(
            'live-sites',
            'Other entry points',
            `Selected one main website. ${rest.length} additional index.html files may belong to other sites or subpages.`,
          )
      } catch (e) {
        signal.throwIfAborted()
        skip(
          'live-build',
          'Prepare the website',
          e instanceof SetupError
            ? e.message
            : 'This web project could not be prepared in the isolated builder.',
        )
        if (process.env.AUTOTEST_DEBUG) console.error(e)
      }
    } else
      skip(
        'live-build',
        'Prepare the website',
        'No supported index.html was found. Server-rendered projects require their own build environment.',
      )
    stage = 'backend'
    try {
      backend = await startBackend({ root, signal, restoredDir: site?.restoredDir, onProgress: step(40, 52) })
      checks.push(...backend.checks)
    } catch {
      signal.throwIfAborted()
      skip('live-backend', 'Backend startup', 'The backend runner was unavailable.')
    }
    if (site) {
      stage = 'browser'
      onProgress(53, 'Opening the app in a fresh Chrome sandbox')
      const base = '/' + site.rel
      const relative = site.rel
        ? pages.map((p) => (p === base ? '/' : p.startsWith(base + '/') ? p.slice(base.length) : p))
        : pages
      checks.push(
        ...(await browse({ site, backend, pages: relative, signal, onProgress: step(55, 100), retest })),
      )
    }
  } catch (e) {
    signal.throwIfAborted()
    if (process.env.AUTOTEST_DEBUG) console.error(e)
    skip(
      'live-' + stage,
      'Live testing',
      stage === 'browser'
        ? 'Chrome could not complete the isolated visit. Check the browser installation and sandbox support.'
        : 'The isolated test environment could not start.',
    )
  } finally {
    await backend?.close?.()
  }
  return checks
}
