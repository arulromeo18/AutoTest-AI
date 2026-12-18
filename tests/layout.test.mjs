import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotSource, checkLayout } from '../server/layout.mjs'

test('preview strips active elements and unsupported loads, bypasses empty JS shells', () => {
  const result = snapshotSource(
    '<meta http-equiv=refresh content=0><script>throw 1</script><body onload="bad()"><iframe></iframe><link rel=preconnect href="/"><svg></svg><p>Hello</p><a href="https://example.com">Visit</a>',
  )
  assert.doesNotMatch(result, /refresh|onload|script|iframe|preconnect|svg|href/)
  assert.match(result, /Hello/)
  assert.equal(snapshotSource('<title>App</title><div id="root"></div>'), undefined)
})

test(
  'static preview loads local CSS at two sizes but never runs page scripts',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'preview-test-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    process.env.AUTOTEST_CHROME = process.env.AUTOTEST_FIXTURE_CHROME
    await writeFile(
      join(root, 'index.html'),
      '<link rel="stylesheet" href="site.css"><p>My site</p><script>document.body.innerHTML=""</script>',
    )
    await writeFile(join(root, 'site.css'), 'body{width:650px;}')
    const results = await checkLayout({ root, signal: new AbortController().signal })
    assert.deepEqual(
      results.map((c) => c.status),
      ['pass', 'warn'],
    )
    assert.ok(results[1].screenshot.startsWith('data:image/jpeg'))
  },
)
