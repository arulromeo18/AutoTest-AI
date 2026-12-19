import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { createStore } from '../server/store.mjs'
import { createQueue } from '../server/jobs.mjs'

// Node runs this file in its own process. Never use a developer's local services.
delete process.env.AUTOTEST_RUNNER
delete process.env.AUTOTEST_LIVE
delete process.env.OLLAMA_MODEL
const link = 'https://github.com/example/store'

test('upgrading local history preserves reports and counts completed browser checks only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'autotest-history-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const file = join(dir, 'history.sqlite')
  const old = new DatabaseSync(file)
  old.exec(
    'CREATE TABLE scans(id TEXT PRIMARY KEY,started,finished,state,name,url,stage,progress,branch,sha,score,problems,report)',
  )
  const report = {
    checks: [
      { id: 'live-build', status: 'pass' },
      { id: 'live-desktop', status: 'fail' },
      { id: 'live-mobile', status: 'skip' },
    ],
  }
  old.prepare("INSERT INTO scans(id,state,report) VALUES ('prior','done',?)").run(JSON.stringify(report))
  old.close()
  for (let i = 0; i < 2; i++) {
    const store = createStore(file)
    try {
      assert.equal(store.list()[0].browserChecks, 1)
      assert.deepEqual(store.report('prior'), report)
    } finally {
      store.close()
    }
  }
})

async function waitFor(predicate) {
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('Timed out waiting for the queue')
    await pause(20)
  }
}

test('queue scans two commits, retains branch-specific history, and disposes of source files', async (t) => {
  const db = createStore(':memory:')
  t.after(() => db.close())
  const dirs = []
  const queue = createQueue(db, async ({ url, workDir, onProgress }) => {
    dirs.push(workDir)
    onProgress(10, 'Importing fixture')
    const source = dirs.length === 1 ? 'const item = ;' : 'const item = 1;'
    const spec = JSON.stringify({
      openapi: '3.1.0',
      paths: { '/cart': { get: { responses: { 200: { description: 'OK' } } } } },
    })
    await writeFile(join(workDir, 'cart.js'), source)
    await writeFile(join(workDir, 'openapi.json'), spec)
    return {
      fullName: 'example/store',
      url,
      branch: 'main',
      sha: String(dirs.length).repeat(40),
      files: 2,
      bytes: source.length + spec.length,
      root: workDir,
    }
  })
  assert.throws(() => queue.submit('https://example.org/fake/repo'), /GitHub/)
  const first = queue.submit(link + '?tab=readme')
  await waitFor(() => db.read(first.id).state === 'running')
  const second = queue.submit(link)
  assert.equal(first.url, link)
  assert.equal(second.state, 'queued')
  await waitFor(() => ['failed', 'done'].includes(db.read(second.id).state))
  assert.equal(db.read(first.id).state, 'done')
  assert.equal(db.read(second.id).state, 'done')
  await waitFor(() => dirs.every((dir) => !existsSync(dir)))
  const before = db.report(first.id)
  const after = db.report(second.id)
  assert.equal(before.comparison, undefined)
  assert.equal(after.comparison.sha, before.sha)
  assert.ok(after.comparison.fixed.length)
  assert.ok(after.score > before.score)
  assert.equal(after.endpoints, 1)
  assert.match(after.apiTests, /openapi.json/)
  assert.ok(after.counts.skip > 0)
  assert.equal(after.root, undefined)
  assert.equal(db.previous('Example/Store', 'main').sha, after.sha)
  assert.equal(db.previous('example/store', 'preview'), null)
  assert.deepEqual(
    db.list().map((item) => item.id),
    [second.id, first.id],
  )
  assert.equal(db.read(second.id).progress, 100)
  assert.equal(db.read(second.id).problems, after.counts.fail + after.counts.warn)
  assert.equal(db.read(second.id).browserChecks, 0)
  assert.equal(queue.cancel(second.id), false)
  db.remove(second.id)
  assert.equal(db.report(second.id), null)
  assert.equal(db.previous('example/store', 'main').sha, before.sha)
})

test('cancelling queued and active imports still allows the next job to run and record an import error', async (t) => {
  const db = createStore(':memory:')
  t.after(() => db.close())
  const dirs = []
  const calls = []
  t.mock.method(console, 'error', () => {})
  const queue = createQueue(db, async ({ url, workDir, signal, onProgress }) => {
    calls.push(url)
    dirs.push(workDir)
    onProgress(25, 'Downloading')
    if (url === link) await pause(15_000, null, { signal })
    throw new Error('Repository not found')
  })
  const active = queue.submit(link)
  const waiting = queue.submit(link + '-waiting')
  const last = queue.submit(link + '-missing')
  await waitFor(() => db.read(active.id).state === 'running')
  assert.equal(queue.cancel(waiting.id), true)
  assert.equal(queue.cancel(waiting.id), false)
  assert.equal(queue.cancel(active.id), true)
  await waitFor(() => db.read(last.id).state === 'failed')
  await waitFor(() => dirs.every((dir) => !existsSync(dir)))
  assert.deepEqual(calls, [link, link + '-missing'])
  assert.equal(db.read(active.id).state, 'cancelled')
  assert.equal(db.read(waiting.id).state, 'cancelled')
  assert.equal(db.read(last.id).stage, 'Repository not found')
  assert.ok(db.list().every((row) => row.finished && db.report(row.id) === null))
  assert.equal(db.previous('example/store', 'main'), null)
})

test('Hosted review completes on real files without launching a browser or containers', async (t) => {
  const db = createStore(':memory:')
  t.after(() => db.close())
  const queue = createQueue(
    db,
    async ({ workDir, url }) => {
      const source = '<html><title>Fixture</title><body>Store</body></html>'
      await writeFile(join(workDir, 'index.html'), source)
      return {
        fullName: 'example/store',
        url,
        branch: 'main',
        sha: 'a'.repeat(40),
        files: 1,
        bytes: source.length,
        root: workDir,
      }
    },
    true,
  )
  const { id } = queue.submit(link)
  await waitFor(() => ['failed', 'done'].includes(db.read(id).state))
  assert.equal(db.read(id).state, 'done')
  const checks = db.report(id).checks
  assert.equal(checks.find((x) => x.id === 'hosted-review')?.status, 'skip')
  assert.ok(checks.some((x) => x.status !== 'skip'))
  assert.ok(!checks.some((x) => x.id.startsWith('live-') && x.status !== 'skip'))
})
