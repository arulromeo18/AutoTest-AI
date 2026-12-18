import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runTests } from '../server/runtime.mjs'
import { browserProbe } from '../server/runtime-browser.mjs'

async function fixture(t, files) {
  const prefix = path.join(await realpath(tmpdir()), 'autotest-fixture-')
  const root = await mkdtemp(prefix)
  t.after(async () => {
    assert.ok((await realpath(root)).startsWith(prefix))
    await rm(root, { recursive: true, force: true })
  })
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(root, file), text)
  return root
}

function fakeDocker(t, results) {
  const runner = process.env.AUTOTEST_RUNNER
  process.env.AUTOTEST_RUNNER = 'docker'
  t.after(() => {
    if (runner === undefined) delete process.env.AUTOTEST_RUNNER
    else process.env.AUTOTEST_RUNNER = runner
  })
  const calls = []
  t.mock.method(childProcess, 'spawn', (bin, args, options) => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => queueMicrotask(() => child.emit('close', null))
    const result = results.shift()
    calls.push({ bin, args, options, child })
    queueMicrotask(() => {
      if (result === 'wait') return
      if (result instanceof Error) return child.emit('error', result)
      if (result?.out) child.stdout.write(result.out)
      if (result?.err) child.stderr.write(result.err)
      child.emit('close', result?.code ?? 0)
    })
    return child
  })
  return calls
}

test('runner is opt-in and never starts a local command by default', async (t) => {
  const calls = fakeDocker(t, [])
  delete process.env.AUTOTEST_RUNNER
  const { checks } = await runTests({})
  assert.equal(calls.length, 0)
  assert.equal(checks[0].status, 'skip')
})

test('uses disposable constrained offline environments and parses actual test counts', async (t) => {
  const root = await fixture(t, { 'package.json': '{"scripts":{"test":"never-run-me"}}', 'main.py': '' })
  const calls = fakeDocker(t, [
    { out: '# tests 3\n# pass 2\n# fail 0\n# skipped 1\n# todo 0\n' },
    { code: 1, err: 'FAIL: test_total\nRan 4 tests in 0.1s\nFAILED (failures=1)\n' },
  ])
  const { checks } = await runTests({ root })
  assert.deepEqual(
    checks.map((c) => c.status),
    ['pass', 'skip', 'fail'],
  )
  assert.match(checks[0].summary, /2 tests passed/)
  assert.match(checks[2].evidence[0].detail, /test_total/)
  assert.equal(calls.length, 2)
  for (const { bin, args, options } of calls) {
    assert.equal(bin, 'docker')
    assert.equal(options.shell, false)
    assert.ok(!args.join(' ').includes('never-run-me'))
    for (const arg of [
      '--rm',
      '--network=none',
      '--pull=never',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=65534:65534',
      '--cpus=1',
      '--pids-limit=128',
      '--memory=768m',
      '--entrypoint=/usr/bin/timeout',
      '60s',
      `type=bind,src=${root},dst=/project,readonly`,
    ]) {
      assert.ok(args.includes(arg), arg)
    }
  }
})

test('Node 24 measures line, branch and function coverage on synthetic source excluding tests', async (t) => {
  const root = await fixture(t, {
    'math.cjs': 'exports.inc = n => n + 1\nexports.double = n => {\n  return n * 2\n}\n',
    'math.test.cjs':
      "require('node:test')('increment', () => require('node:assert').equal(require('./math.cjs').inc(1), 2))",
  })
  const results = [{}]
  const calls = fakeDocker(t, results)
  await runTests({ root })
  // Use the exact native flags on this fixed, developer-authored sample only.
  const command = calls[0].args.slice(calls[0].args.indexOf('60s') + 2)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const out = childProcess.execFileSync(process.execPath, command, { cwd: root, encoding: 'utf8', env })
  assert.doesNotMatch(out.slice(out.indexOf('# start of coverage report')), /math\.test\.cjs/)
  results.push({ out })
  const { checks } = await runTests({ root })
  assert.equal(checks[0].status, 'pass', out)
  assert.equal(checks[1].status, 'pass', out)
  assert.match(checks[1].summary, /[0-9.]+% of lines/)
  assert.match(checks[1].evidence[0].detail, /Functions 50(?:\.00)?%/)
  assert.equal(checks[1].evidence[1].file, 'math.cjs')
})

test('coverage preserves nested paths and cannot turn a failed suite into a pass', async (t) => {
  const root = await fixture(t, { 'package.json': '{}' })
  const header = '# tests 1\n# pass 0\n# fail 1\n# start of coverage report\n'
  const file = '# src | | | | \n#  math.js | 75.00 | 100.00 | 50.00 | 3\n'
  const total = '# all files | 75.00 | 100.00 | 50.00 | \n# end of coverage report\n'
  fakeDocker(t, [
    { code: 1, out: header + file + total },
    { code: 1, out: header + total },
    { code: 1, out: header + file + total.replace('75.00', '900.00') },
    { code: 1, out: header + file },
  ])
  const { checks } = await runTests({ root })
  assert.equal(checks[0].status, 'fail')
  assert.equal(checks[1].evidence[1].file, 'src/math.js')
  for (let i = 0; i < 3; i++) assert.equal((await runTests({ root })).checks[1].status, 'skip')
})

test('missing Docker, timeouts, missing packages and zero tests are never passes', async (t) => {
  const root = await fixture(t, { 'package.json': '{}' })
  fakeDocker(t, [
    new Error('ENOENT'),
    { code: 125 },
    { code: 137 },
    { code: 1, out: '# Error: Cannot find module\n# tests 1\n# fail 1' },
    { out: '# tests 0\n# pass 0\n# fail 0' },
  ])
  for (let i = 0; i < 5; i++) {
    const { checks } = await runTests({ root })
    assert.equal(checks[0].status, 'skip')
  }
})

test('unsupported test frameworks are reported without executing scripts', async (t) => {
  const root = await fixture(t, { 'package.json': '{"scripts":{"test":"vitest run"}}' })
  const calls = fakeDocker(t, [])
  const { checks } = await runTests({ root })
  assert.equal(calls.length, 0)
  assert.equal(checks[0].status, 'skip')
})

test('stops runaway output and requests container removal', async (t) => {
  const root = await fixture(t, { 'main.py': '' })
  const calls = fakeDocker(t, [{ out: 'a'.repeat(2200000) }, {}])
  const { checks } = await runTests({ root })
  assert.equal(checks[0].status, 'skip')
  assert.deepEqual(calls[1].args, ['rm', '--force', calls[0].args[2]])
})

test('cancellation stops the Docker client and its named container', async (t) => {
  const root = await fixture(t, { 'main.py': '' })
  const calls = fakeDocker(t, ['wait', {}])
  const controller = new AbortController()
  const pending = runTests({
    root,
    signal: controller.signal,
    onProgress: (_, message) => {
      if (message === 'Python unit tests') queueMicrotask(() => controller.abort())
    },
  })
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(calls[1].args, ['rm', '--force', calls[0].args[2]])
})

test('browser supplies phone layout warnings, link status and bounded screenshots', async (t) => {
  const root = await fixture(t, { 'index.html': '' })
  const calls = fakeDocker(t, [
    {
      out: JSON.stringify({
        desktop: { visible: true, overflow: 0, errors: 0, blocked: 0, width: 1280, screenshot: '/9j/2Q==' },
        mobile: {
          visible: true,
          overflow: 32,
          errors: 0,
          blocked: 1,
          width: 390,
          screenshot: 'a'.repeat(200000),
        },
        link: { path: '/shop.html', ok: true },
      }),
    },
  ])
  const { checks } = await runTests({ root })
  assert.deepEqual(
    checks.map((c) => c.status),
    ['pass', 'warn', 'pass'],
  )
  assert.match(checks[0].screenshot, /^data:image\/jpeg;base64,/)
  assert.equal(checks[1].screenshot, undefined)
  assert.match(calls[0].child.stdin.read().toString(), /opt\/probe\/node_modules\/playwright/)
})

// A developer-authored synthetic fixture only. Never point the host browser at imported projects.
test(
  'real Chromium visits two screen sizes and follows a link on a synthetic page',
  {
    skip: !process.env.AUTOTEST_FIXTURE_CHROME,
  },
  async (t) => {
    const root = await fixture(t, {
      'index.html': '<style>body{min-width:600px}</style><a href="/shop.html">Shop</a>',
      'shop.html': '<strong>Products</strong>',
    })
    const { chromium } = await import('playwright-core')
    const probe = {
      launch: (opts) => chromium.launch({ ...opts, executablePath: process.env.AUTOTEST_FIXTURE_CHROME }),
    }
    const data = await browserProbe({ chromium: probe }, root)
    assert.ok(data.desktop.visible)
    assert.equal(data.desktop.overflow, 0)
    assert.ok(data.mobile.overflow > 100)
    assert.ok(data.desktop.screenshot?.startsWith('/9j/'))
    assert.ok(data.link.ok)
  },
)

if (process.env.AUTOTEST_TEST_DOCKER === '1') {
  test('local Docker images can run all supported task types', async (t) => {
    assert.equal(process.env.AUTOTEST_RUNNER, 'docker')
    const root = await fixture(t, {
      'math.cjs': 'exports.sum = (a,b) => a+b',
      'sum.test.cjs':
        "require('node:test')('sum', () => require('node:assert/strict').equal(require('./math.cjs').sum(2,2), 4))",
      'test_sum.py':
        'import unittest\nclass TestSum(unittest.TestCase):\n    def test_sum(self): self.assertEqual(2+2,4)',
      'index.html': '<a href="/shop.html">Shop</a>',
      'shop.html': '<p>Products</p>',
    })
    await chmod(root, 0o755)
    const { checks } = await runTests({ root })
    assert.deepEqual(
      checks.map((c) => c.id),
      [
        'runtime-node',
        'runtime-node-coverage',
        'runtime-python',
        'runtime-browser-desktop',
        'runtime-browser-mobile',
        'runtime-browser-link',
      ],
      checks.map((c) => c.summary).join('\n'),
    )
    for (const check of checks) assert.equal(check.status, 'pass', check.summary)
  })
}
