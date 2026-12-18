import test from 'node:test'
import assert from 'node:assert/strict'
import { describe, describeCheck, groupEvidence, liveResults } from '../server/presentation.mjs'
import { summarize, promptFor, planFor } from '../server/reports.mjs'

const warning = {
  id: 'empty-catches',
  title: 'Error handling',
  summary: 'Review',
  status: 'warn',
  findings: 7,
  checked: 10,
  evidence: [
    { file: 'other.js', line: 1 },
    ...[7, 3, 2, 1, 5, 4].map((line) => ({ file: 'src/changes.js', line })),
  ],
}
const report = (checks) => ({
  checks,
  ...summarize(checks),
  fullName: 'owner/repo',
  sha: '12345678',
  branch: 'main',
  pages: ['/login'],
})

test('existing scan shows meaningful scope and prioritizes repeated evidence without mutating it', () => {
  const saved = report([warning, { id: 'runtime-offline', status: 'skip' }])
  const before = structuredClone(saved)
  const view = describe(saved)
  assert.equal(view.scope, 'Source review')
  assert.equal(view.headline, '1 warning to review')
  assert.match(view.summary, /changes.js/)
  assert.match(view.limitations, /Sign-in/)
  const [first] = groupEvidence(warning)
  assert.deepEqual(first.lines, [1, 2, 3, 4, 5, 7])
  assert.match(describeCheck(warning, saved).summary, /7 of 10/)
  assert.equal(planFor(saved)[0].targets.length, 7)
  assert.match(promptFor(saved), /"line":4/)
  assert.deepEqual(before, saved)
})
test('no score, static preview and runtime results have distinct conclusions', () => {
  assert.equal(describe(report([{ status: 'skip', id: 'runtime-offline' }])).headline, 'No checks completed')
  assert.equal(describe(report([{ id: 'layout-desktop', status: 'pass' }])).scope, 'Source and layout review')
  assert.equal(describe(report([{ id: 'runtime-node', status: 'fail' }])).scope, 'Source and runtime checks')
})
test('successful setup alone does not imply that browser features were tested', () => {
  const checks = [
    { id: 'live-build', status: 'pass' },
    { id: 'live-browser', status: 'skip' },
    { id: 'live-backend', status: 'skip' },
    { id: 'live-limits', status: 'skip' },
  ]
  const view = describe(report(checks))
  assert.equal(view.scope, 'Source and build checks')
  assert.match(view.limitations, /No browser checks completed/)
  assert.match(view.limitations, /backend was not verified/)
  assert.equal(liveResults(checks).tests.length, 0)
  assert.equal(liveResults([{ id: 'layout-desktop', status: 'pass' }]), undefined)
})
test('page redirects and unavailable features stay separate from completed browser checks', () => {
  const checks = [
    { id: 'live-build', status: 'pass' },
    { id: 'live-backend', status: 'pass' },
    { id: 'live-desktop', status: 'pass' },
    { id: 'live-mobile', status: 'warn', summary: 'Page overflows' },
    { id: 'live-page-/protected', status: 'skip' },
    { id: 'live-control', status: 'pass' },
    { id: 'runtime-unit', status: 'skip' },
    { id: 'live-limits', status: 'skip' },
  ]
  const live = liveResults(checks)
  assert.equal(live.summary, '3 browser checks completed · 1 skipped')
  assert.equal(live.serverRan, true)
  const view = describe(report(checks))
  assert.match(view.scope, /browser tests/)
  assert.match(view.summary, /Page overflows/)
  assert.doesNotMatch(view.limitations, /app did not run|backend was not verified/)
})
