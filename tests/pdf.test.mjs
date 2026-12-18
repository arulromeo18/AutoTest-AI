import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { pdf } from '../server/pdf.mjs'
import { demo } from '../server/demo.mjs'
import { summarize } from '../server/reports.mjs'

// pdf-lib exposes the page streams directly. Verify our standard-font text
// placements and labels without adding a runtime PDF rendering dependency.
async function pagesFor(checks, options = {}) {
  const data = { ...demo, sample: false, ...options, checks, ...summarize(checks) }
  const file = await pdf(data, { finished: Date.UTC(2026, 0, 18, 12) })
  const doc = await PDFDocument.load(file)
  return doc.getPages().map((page, index) => {
    assert.ok(Math.abs(page.getWidth() - 595.28) < 0.1)
    assert.ok(Math.abs(page.getHeight() - 841.89) < 0.1)
    const stream = page.node.Contents().lookup(0)
    const commands = inflateSync(stream.contents).toString()
    const strings = [...commands.matchAll(/1 0 0 1 ([-.\d]+) ([-.\d]+) Tm\n<([^>]*)>/g)].map(
      ([, x, y, text]) => {
        assert.ok(Number(x) >= 39 && Number(x) < 555.28, 'text outside the page width')
        assert.ok(Number(y) > 26 && Number(y) < 815, 'text outside the page height')
        return Buffer.from(text, 'hex').toString('latin1')
      },
    )
    assert.ok(strings.at(-1).match(new RegExp(`^${index + 1} +/ +${doc.getPageCount()}$`)))
    return strings.join(' ').replace(/\s+/g, ' ')
  })
}

test('PDF includes the review scope, grouped evidence and reasons for unverified checks', async () => {
  const pages = await pagesFor([
    {
      id: 'empty-catches',
      status: 'warn',
      title: 'Unreported errors',
      summary: 'Missing handling.',
      checked: 20,
      findings: 3,
      evidence: [17, 5, 7].map((line) => ({ file: 'src/utils.js', line, detail: 'No instructions.' })),
    },
    {
      id: 'runtime-offline',
      status: 'skip',
      title: 'Application tests',
      summary: 'The project could not be run.',
    },
    { id: 'package-json', status: 'pass', title: 'Package settings', summary: 'Valid JSON.' },
  ])
  assert.equal(pages.length, 3)
  assert.match(pages[0], /SOURCE REVIEW/)
  assert.match(pages[0], /2 \/ 3 completed/)
  assert.match(pages[0], /Security was not assessed/)
  assert.match(pages[0], /JAN 2026/)
  assert.match(pages[1], /src\/utils.js:5, 7, 17/)
  assert.match(pages[1], /Verify/)
  assert.match(pages[2], /The project could not be run/)
  assert.match(pages[2], /Valid JSON/)
})

test('unscored report and fictional examples are identified on the exported pages', async () => {
  const unscored = await pagesFor([
    { status: 'skip', title: 'Skipped', summary: 'Missing environment', id: 'runtime-offline' },
  ])
  assert.match(unscored[0], /No score available/)
  const sample = await pagesFor(demo.checks, { sample: true })
  assert.ok(sample.every((page) => page.includes('SAMPLE')))
})

test('long findings continue on a new page and retain the final evidence entry', async () => {
  const evidence = Array.from({ length: 50 }, (_, i) => ({
    file: 'nested/'.repeat(10) + i + '.tsx',
    detail: 'n'.repeat(128) + i,
  }))
  const pages = await pagesFor([
    { id: 'long', status: 'fail', title: 'Check the components', summary: 'A long list.', evidence },
  ])
  assert.ok(pages.length > 3)
  assert.match(pages.join(' '), /49\.tsx/)
})
