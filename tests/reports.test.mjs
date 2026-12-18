import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { pdf } from '../server/pdf.mjs'
import { answer, buildReport, planFor, promptFor, summarize } from '../server/reports.mjs'

delete process.env.OLLAMA_MODEL
const repo = { fullName: 'example/shop', branch: 'main', sha: '123456789'.repeat(4) + 'abcd', files: 2 }
const issue = {
  id: 'local-links',
  category: 'features',
  title: 'Product link',
  status: 'fail',
  summary: 'The product link is broken.',
  impact: 'Visitors cannot open a product.',
  fix: 'Correct the product URL.',
  evidence: [{ file: 'index.html', line: 8, detail: 'missing.html' }],
  steps: ['Select an item.', 'Follow the link.'],
}
const passing = {
  id: 'viewport',
  title: 'Mobile layout',
  status: 'pass',
  summary: 'Page declares a mobile viewport.',
}
const skipped = { id: 'runtime', title: 'Browser test', status: 'skip', summary: 'No browser is installed.' }
const warning = {
  id: 'field-labels',
  title: 'Missing label',
  status: 'warn',
  summary: 'This field may be hard to identify.',
}

const reportFor = (checks = [passing, skipped, warning, issue], previous) =>
  buildReport({ repo, analysis: { checks }, runtime: { checks: [] }, contracts: { checks: [] }, previous })

test('score gives warnings half credit, excludes skipped checks, and stays null when nothing ran', () => {
  const report = reportFor()
  assert.equal(report.score, 50)
  assert.deepEqual(report.counts, { pass: 1, warn: 1, fail: 1, skip: 1 })
  assert.equal(report.checks[0].id, issue.id)
  assert.equal(report.security, 'Not assessed')
  assert.equal(summarize([passing, skipped]).score, 100)
  assert.equal(summarize([passing, skipped]).label, 'Partial results')
  assert.equal(summarize([skipped]).score, null)
  assert.equal(summarize([]).score, null)
})

test('comparisons count verified fixes and regressions only, separating skipped or missing checks', () => {
  const previous = reportFor()
  const next = reportFor(
    [
      { ...issue, status: 'skip' },
      { ...skipped, status: 'fail' },
      { ...warning, status: 'pass' },
      { ...passing, status: 'warn' },
    ],
    previous,
  )
  assert.deepEqual(next.comparison.fixed, [warning.title])
  assert.deepEqual(next.comparison.newIssues, [passing.title])
  assert.equal(next.comparison.comparable, false)
  const partial = reportFor([passing], previous)
  assert.deepEqual(partial.comparison.fixed, [])
  assert.equal(partial.comparison.comparable, false)
  const verified = reportFor([passing, skipped, warning, { ...issue, status: 'pass' }], previous)
  assert.deepEqual(verified.comparison.fixed, [issue.title])
  assert.equal(verified.comparison.comparable, true)
})

test('fix prompts and regression plans include selected evidence and omit skipped checks', () => {
  const report = reportFor()
  const all = promptFor(report)
  for (const detail of [
    repo.fullName,
    repo.sha.slice(0, 7),
    issue.title,
    issue.fix,
    issue.steps[0],
    warning.title,
    'index.html',
    'regression tests',
  ]) {
    assert.ok(all.includes(detail))
  }
  assert.ok(!all.includes(skipped.title))
  assert.ok(!promptFor(report, [issue]).includes(warning.title))
  const plan = planFor(report)
  assert.deepEqual(plan[0].targets, ['index.html:8'])
  assert.ok(plan.some((row) => row.title === 'Form validation'))
})

test('browser fix verification requires the same control on a different commit', () => {
  const action = { ...issue, id: 'live-control', target: 'abc', screenshot: 'prior' }
  const previous = reportFor([action])
  previous.sha = 'before'
  const pass = { ...action, status: 'pass', screenshot: 'now' }
  for (const [current, state] of [
    [pass, 'verified'],
    [action, 'open'],
    [{ ...pass, status: 'skip' }, 'unverified'],
    [{ ...pass, target: 'other' }, 'unverified'],
    [undefined, 'unverified'],
  ]) {
    const { comparison } = reportFor(current ? [current] : [], previous)
    assert.equal(comparison.verification[0].state, state)
    assert.equal(comparison.fixed.length, state === 'verified' ? 1 : 0)
    if (state === 'verified') assert.equal(comparison.verification[0].image, 'prior')
  }
  const repeat = reportFor([pass], reportFor([action])).comparison
  assert.equal(repeat.verification[0].state, 'repeat')
  assert.deepEqual(repeat.fixed, [])
  const legacy = reportFor([pass], reportFor([{ ...action, target: undefined }]))
  assert.equal(legacy.comparison.verification[0].state, 'unverified')
})

test('offline answers point to evidence, acknowledge missing information and avoid launch assurances', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('No network expected'))
  const report = reportFor()
  const ask = async (question) => {
    const response = await answer(report, question)
    assert.equal(response.source, 'Report lookup')
    return response.text
  }
  assert.match(await ask('What should I fix first?'), /Correct the product URL/)
  assert.match(await ask('What was skipped?'), /No browser/)
  assert.match(await ask('Tell me about the product'), /link is broken/)
  assert.match(await ask('Can I launch?'), /Security was not assessed/)
  assert.match(await ask('Database backups?'), /find evidence/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('PDF export is readable across multiple pages with long evidence and non-Latin text', async () => {
  const checks = Array.from({ length: 24 }, (_, i) => ({
    ...issue,
    id: String(i),
    title: 'Product ' + i + ' 🛒',
    summary: 'உதாரணம் ' + issue.summary,
    evidence: [{ file: 'index.html', line: i + 1, detail: 'x'.repeat(200) }],
  }))
  const output = await pdf(reportFor(checks, reportFor()))
  assert.equal(output.subarray(0, 5).toString(), '%PDF-')
  const doc = await PDFDocument.load(output)
  assert.ok(doc.getPageCount() > 1)
  assert.ok(doc.getPages().every((page) => page.node.Contents()))
})
