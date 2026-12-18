import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import childProcess from 'node:child_process'
import { startBackend } from '../server/backend.mjs'

async function fixture(t, { mongo = false, lock = true } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'autotest-api-fixture-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const dir = path.join(root, 'Nested App', 'backend')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      scripts: { start: 'node server.js && should-not-run', postinstall: 'should-not-run' },
      dependencies: { express: '4', ...(mongo ? { mongoose: '8' } : {}) },
    }),
  )
  await writeFile(path.join(dir, 'server.js'), 'throw Error("Synthetic fixture should not run")')
  if (lock) await writeFile(path.join(dir, 'package-lock.json'), '{}')
  const prev = process.env.AUTOTEST_RUNNER
  t.after(() => {
    if (prev === undefined) delete process.env.AUTOTEST_RUNNER
    else process.env.AUTOTEST_RUNNER = prev
  })
  process.env.AUTOTEST_RUNNER = 'docker'
  return { root, dir }
}

const hydrate = async () => {}
const reply = (status = 200, contentType = 'application/json') =>
  JSON.stringify({
    status,
    contentType,
    body: Buffer.from('{"ok":true}').toString('base64'),
  })
function mockDocker(t, responses = []) {
  const calls = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.equal(file, 'docker')
    assert.equal(options.shell, false)
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new PassThrough()
    child.kill = () => child.emit('close', null)
    const call = { args, stdin: '' }
    calls.push(call)
    child.stdin.on('data', (chunk) => (call.stdin += chunk))
    queueMicrotask(() => {
      const data = responses.shift()
      if (data instanceof Error) return child.emit('error', data)
      if (data) child.stdout.write(data)
      child.emit('close', 0)
    })
    return child
  })
  return calls
}

test('nested API detection works with spaces and does no network work without Docker', async (t) => {
  const { root } = await fixture(t, { mongo: true })
  delete process.env.AUTOTEST_RUNNER
  const calls = mockDocker(t)
  const result = await startBackend({ root }, { hydrate: () => assert.fail('no dependencies') })
  assert.equal(result.checks[0].status, 'skip')
  assert.match(result.checks[0].summary, /MongoDB/)
  assert.equal(calls.length, 0)
  await writeFile(path.join(root, 'Nested App/backend/package.json'), '{"dependencies":{"react": "19"}}')
  assert.deepEqual((await startBackend({ root })).checks, [])
})
test('does not install any dependencies before checking local images and lockfiles', async (t) => {
  const { root, dir } = await fixture(t, { lock: false })
  const calls = mockDocker(t, [new Error('no docker')])
  const avoid = { hydrate: () => assert.fail('no dependencies') }
  assert.match((await startBackend({ root }, avoid)).checks[0].summary, /package-lock/)
  assert.equal(calls.length, 0)
  await writeFile(path.join(dir, 'package-lock.json'), '{}')
  assert.match((await startBackend({ root }, avoid)).checks[0].summary, /Check Docker/)
  assert.equal(calls.length, 1)
})
test('isolated MongoDB and Node use shared loopback, request data stays off the command line, cleanup is idempotent', async (t) => {
  const { root, dir } = await fixture(t, { mongo: true })
  const calls = mockDocker(t, ['db', 'node', 'started', 'started', reply(), reply(202, 'text/html')])
  let prepared = false
  const instance = await startBackend(
    { root },
    {
      hydrate: async (opts) => {
        assert.equal(opts.dir, dir)
        prepared = true
      },
    },
  )
  assert.ok(prepared)
  assert.equal(instance.checks[0].status, 'pass')
  const [db, app] = calls.slice(2, 4).map((c) => c.args)
  for (const args of [db, app]) {
    for (const flag of [
      '--read-only',
      '--pull=never',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=65534:65534',
      '--memory=768m',
      '--rm',
    ])
      assert.ok(args.includes(flag))
    assert.ok(
      !args.some(
        (x) => x.includes('should-not-run') || x.includes('docker.sock') || x.startsWith('--publish'),
      ),
    )
  }
  assert.ok(db.includes('--network=none'))
  assert.ok(app.includes('--network=container:' + db[db.indexOf('--name') + 1]))
  assert.ok(app.includes('--workdir=/project/Nested App/backend'))
  assert.ok(app.includes('type=bind,src=' + root + ',dst=/project,readonly'))
  assert.equal(app.at(-1), './server.js')
  assert.equal(JSON.parse(calls[4].stdin).path, '/api/health')
  const replyData = await instance.request({
    path: '/api/stats',
    method: 'POST',
    headers: { cookie: 'never', accept: 'text/plain' },
    body: Buffer.from('sample'),
  })
  assert.equal(replyData.status, 202)
  assert.equal(replyData.contentType, 'text/plain')
  assert.equal(replyData.body.toString(), '{"ok":true}')
  assert.ok(!calls[5].args.join(' ').includes('api/stats'))
  assert.deepEqual(JSON.parse(calls[5].stdin).headers, { accept: 'text/plain' })
  for (const path of ['https://invalid.example', '//remote', '/bad\nrequest']) {
    await assert.rejects(instance.request({ path }))
  }
  await assert.rejects(instance.request({ path: '/', method: 'CONNECT' }))
  await assert.rejects(instance.request({ path: '/', body: Buffer.alloc(300000) }))
  await instance.close()
  await instance.close()
  await assert.rejects(instance.request({ path: '/' }))
  assert.deepEqual(
    calls.slice(6).map((c) => c.args),
    [
      ['rm', '--force', app[app.indexOf('--name') + 1]],
      ['rm', '--force', db[db.indexOf('--name') + 1]],
    ],
  )
})
test('the frontend and API can share a single completed dependency restore', async (t) => {
  const { root, dir } = await fixture(t)
  mockDocker(t, ['node', 'started', reply()])
  const instance = await startBackend(
    { root, restoredDir: dir },
    { hydrate: () => assert.fail('unexpected second restore') },
  )
  assert.equal(instance.checks[0].status, 'pass')
  await instance.close()
})
test('health fallback does not overstate unavailable routes or HTTP 5xx results', async (t) => {
  const { root } = await fixture(t)
  for (const [code, expected] of [
    [404, 'skip'],
    [500, 'fail'],
  ]) {
    const calls = mockDocker(t, ['node', 'started', reply(404), reply(code)])
    const { checks, close } = await startBackend({ root }, { hydrate })
    assert.equal(checks[0].status, expected)
    assert.equal(JSON.parse(calls[3].stdin).path, '/health')
    await close()
    t.mock.restoreAll()
  }
})
test('container failures and cancellation remove temporary containers', async (t) => {
  const { root } = await fixture(t, { mongo: true })
  const calls = mockDocker(t, ['db', 'node', 'started', new Error('failed')])
  assert.equal((await startBackend({ root }, { hydrate })).checks[0].status, 'skip')
  assert.deepEqual(
    calls.slice(4).map((c) => c.args[0]),
    ['rm', 'rm'],
  )
  t.mock.restoreAll()
  const controller = new AbortController()
  const next = mockDocker(t, ['db', 'node', 'started', 'started', reply()])
  const instance = await startBackend({ root, signal: controller.signal }, { hydrate })
  controller.abort()
  await instance.close()
  assert.deepEqual(
    next.slice(5).map((c) => c.args[0]),
    ['rm', 'rm'],
  )
})

if (process.env.AUTOTEST_TEST_DOCKER === '1')
  test('real Docker serves a disposable developer-authored fixture', async (t) => {
    const { root, dir } = await fixture(t)
    await writeFile(
      path.join(dir, 'server.js'),
      "require('node:http').createServer((req,res)=>res.end('fixture')).listen(5000)",
    )
    const { chmod } = await import('node:fs/promises')
    await chmod(root, 0o755)
    const instance = await startBackend({ root }, { hydrate })
    try {
      assert.equal(instance.checks[0].status, 'pass', instance.checks[0].summary)
      assert.equal((await instance.request({ path: '/api/fixture' })).body.toString(), 'fixture')
    } finally {
      await instance.close?.()
    }
  })
