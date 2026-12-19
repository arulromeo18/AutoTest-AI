// Run after npm run build. The reverse proxy and the app both listen on loopback only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { hostedSettings } from '../hosted.mjs'
import { app } from '../server/index.mjs'
import { createStore } from '../server/store.mjs'
const home = await mkdtemp(join(tmpdir(), 'autotest-ai-owner-'))
const key = randomBytes(32).toString('base64')
const settings = hostedSettings({
  PILOT_HOSTED: '1',
  PILOT_OWNER_KEY: key,
  RENDER_EXTERNAL_HOSTNAME: 'autotest-ai.onrender.com',
})
const db = createStore(':memory:')
const server = await app(db, undefined, settings)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const proxy = createServer((req, res) => {
  const headers = { ...req.headers, host: settings.host, 'x-forwarded-proto': 'https' }
  if (headers.origin === 'http://127.0.0.1:' + proxy.address().port)
    headers.origin = 'https://' + settings.host
  const hop = request(
    { host: '127.0.0.1', port: server.address().port, path: req.url, method: req.method, headers },
    (back) => {
      res.writeHead(back.statusCode, back.headers)
      back.pipe(res)
    },
  )
  hop.on('error', () => res.destroy())
  req.pipe(hop)
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
const url = 'http://127.0.0.1:' + proxy.address().port
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(url + '/')
      ? r.continue()
      : r.abort(),
  )
  const stateUrl = url + '/api/scans'
  assert.equal((await fetch(url + '/healthz')).status, 200)
  assert.equal((await fetch(stateUrl)).status, 401)
  await page.goto(url)
  await page.getByText('Private workspace', { exact: true }).waitFor()
  await mkdir('screenshots', { recursive: true })
  await page.screenshot({ path: 'screenshots/owner-login.png' })
  await page.getByLabel('Owner key').fill(key)
  await page.getByRole('button', { name: /Open dashboard/ }).click()
  await page.getByText(/Temporary history/).waitFor()
  assert.equal((await page.request.get(stateUrl)).status(), 200)
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(2, 2)
  await page.screenshot({ path: 'screenshots/hosted-dashboard.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Phone overflow')
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByText('Private workspace', { exact: true }).waitFor()
  assert.equal((await page.request.get(stateUrl)).status(), 401)
  assert.deepEqual(errors, [])
  console.log('AutoTest AI hosted login, workspace, phone, logout and private API passed.')
} finally {
  await browser.close()
  for (const s of [proxy, server]) {
    s.close()
    s.closeAllConnections()
  }
  db.close()
  await rm(home, { recursive: true, force: true, maxRetries: 4 })
}
