import { chromium } from 'playwright-core'
import { app } from '../server/index.mjs'
import { createStore } from '../server/store.mjs'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const live = process.argv.includes('--live')
const db = createStore(':memory:')
const url = 'https://github.com/octocat/Spoon-Knife'
let revision = 0
const fixture = async ({ workDir }) => {
  revision++
  await writeFile(
    join(workDir, 'index.html'),
    `<html><h1>Test</h1><a href="#">Shop</a><img src="/unknown.png">
    <button ${revision > 1 ? 'onclick="filters.hidden=false"' : ''}>Show filters</button><p id="filters" hidden>Collections</p></html>`,
  )
  return {
    root: workDir,
    sha: (revision > 1 ? 'b' : 'a').repeat(40),
    fullName: 'octocat/Spoon-Knife',
    url,
    branch: 'main',
    bytes: 72,
    files: 1,
  }
}
const server = app(db, live ? undefined : fixture)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await chromium.launch({
    executablePath:
      process.env.AUTOTEST_FIXTURE_CHROME ||
      (process.platform === 'win32'
        ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
        : undefined),
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text())
  })
  await page.goto(address)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.getByText('What runs automatically').waitFor()
  assert.equal(await page.locator('.report').count(), 0)
  await page.evaluate(() => document.fonts.ready)
  await mkdir('.autotest', { recursive: true })
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), String(width))
    if ([1440, 390].includes(width)) await page.screenshot({ path: '.autotest/' + width + '.png' })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await click('Watch replay demo')
  await page.locator('.playImage img').evaluate((img) => img.decode())
  await page.locator('.frameTrack button').first().click()
  await page.screenshot({ path: '.autotest/replay.png' })
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('.playBar b').innerText(), 'Close the panel again')
  await click('Play replay')
  await page.getByText('Observed result', { exact: true }).waitFor()
  await click('Compare results')
  await page.getByText('Fix verified').waitFor()
  await page.screenshot({ path: '.autotest/proof.png' })
  await page.setViewportSize({ width: 320, height: 740 })
  assert.ok(await page.locator('.replayViewer').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('View replay')
  await click('Close replay')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByText('View sample report').click()
  await page.getByText('Sample report', { exact: true }).waitFor()
  await click('Developer')
  await page.getByText('Files reviewed').waitFor()
  await click('Simple')
  await click('Guide')
  await click('Close')
  await click('Test plan')
  await page.getByText('Suggested regression tests').waitFor()
  await click('Fix prompts')
  await page.getByText('Copy all prompts').waitFor()
  await click('Ask report')
  await click('What should I fix first?')
  await page.locator('.answer').waitFor()
  await page.locator('.brand').click()
  await page.locator('.entry input').fill('invalid')
  await click('Run tests')
  await page.getByRole('alert').waitFor()
  await page.locator('.entry input').fill('')
  await page.locator('.entry input').evaluate((input, link) => {
    const data = new DataTransfer()
    data.setData('text/plain', link)
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  }, url)
  await page.waitForURL('**/#/report/*')
  await Promise.race([
    page.locator('.reviewStats').waitFor({ timeout: 120000 }),
    page
      .getByText('Try again')
      .waitFor({ timeout: 120000 })
      .then(async () => {
        throw Error(await page.locator('.progress').innerText())
      }),
  ])
  const report = db.report(db.list()[0].id)
  console.log(live ? 'GitHub' : 'Offline fixture', report.fullName, report.sha, report.counts)
  await page.screenshot({ path: '.autotest/scan.png' })
  assert.ok(report.checks.length >= 2)
  assert.equal(db.list().length, 1)
  assert.deepEqual(report.pages, ['/'])
  assert.ok(
    report.checks.find((c) => c.id === 'live-desktop')?.screenshot,
    JSON.stringify(report.checks.filter((c) => c.id.startsWith('live-')).map((c) => c.summary)),
  )
  await page.locator('.snapshot').first().click()
  await page.locator('.capture img').waitFor()
  await click('Close screenshot')
  if (!live) {
    await click('Replay issue')
    await page.locator('.playImage img').evaluate((img) => img.decode())
    assert.equal(await page.locator('.frameTrack button').count(), 2)
    await page.locator('.replayViewer').getByText('Copy fix prompt').click()
    await page.locator('.replayViewer').getByText('Copied').waitFor()
    await page.keyboard.press('Escape')
  }
  await click('View live tests')
  await page.locator('.liveSections').waitFor()
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), 'Report width ' + width)
  }
  await click('Test plan')
  const [suite] = await Promise.all([
    page.waitForEvent('download'),
    page.getByText('Download Playwright page tests').click(),
  ])
  await suite.saveAs('.autotest/pages.spec.mjs')
  await writeFile(
    '.autotest/playwright.config.mjs',
    'export default {testDir:".",testMatch:"pages.spec.mjs",outputDir:"./results"}',
  )
  // The generated root route is checked against our own local HTML, not downloaded code.
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config=.autotest/playwright.config.mjs'],
    {
      env: { ...process.env, AUTOTEST_PORT: String(server.address().port) },
      timeout: 30000,
    },
  )
  assert.match(stdout, /1 passed/)
  await click('Checks')
  await page.locator('.check summary').first().click()
  await click('Download report')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByText('PDF report', { exact: true }).click(),
  ])
  assert.ok(download.suggestedFilename().endsWith('.pdf'))
  assert.equal(await download.failure(), null)
  await click('Retest')
  await page.locator('.comparison').waitFor({ timeout: 60000 })
  if (!live) {
    await page.getByText('Fix verified', { exact: true }).waitFor()
    await click('Compare results')
    const srcs = await page.locator('.proofPair img').evaluateAll((imgs) => imgs.map((img) => img.src))
    assert.equal(srcs.length, 2)
    assert.notEqual(srcs[0], srcs[1])
    assert.equal(srcs[0], report.checks.find((c) => c.id === 'live-control').screenshot)
    await click('Close replay')
    await page.reload()
    await click('Watch retest')
    await click('Close replay')
  }
  await page.getByRole('link', { name: 'History' }).click()
  assert.equal(await page.locator('.pastRow').count(), 2)
  await page.locator('.pastRow button[title=Delete]').first().click()
  await click('Delete')
  await page.waitForFunction(() => document.querySelectorAll('.pastRow').length === 1)
  await page.locator('.brand').click()
  await page.locator('.recent a').first().waitFor()
  assert.equal(await page.locator('.report').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Desktop, phone, invalid link, scan, export, retest, comparison and history checks passed.')
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  db.close()
}
