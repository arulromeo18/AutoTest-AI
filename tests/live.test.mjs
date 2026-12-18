import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import tar from 'tar-stream'
import { hydrate } from '../server/deps.mjs'
import { discover, prepareSite } from '../server/frontend.mjs'
import { serve, runLive } from '../server/live.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'autotest-live-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const dir = join(root, 'Nested app', 'frontend')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'index.html'),
    '<div id="root"></div><script type="module" src="/main.ts"></script>',
  )
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ dependencies: { example: '1.0.0' }, scripts: { postinstall: 'exit 1' } }),
  )
  await writeFile(
    join(dir, 'main.ts'),
    "import {message} from 'example';const title:string=message;document.body.innerHTML='<h1>'+title+'</h1>'",
  )
  await writeFile(join(dir, 'vite.config.js'), "throw Error('Never execute the config')")
  return { root, dir }
}
async function lock(t, dir, mode = 'valid') {
  const zip = tar.pack()
  zip.entry(
    { name: mode === 'traversal' ? 'package/../../bad.js' : 'package/index.js' },
    "export const message='App loaded'",
  )
  zip.finalize()
  const data = gzipSync(await buffer(zip))
  const integrity =
    'sha512-' +
    createHash('sha512')
      .update(mode === 'invalid' ? 'other' : data)
      .digest('base64')
  const resolved =
    mode === 'remote'
      ? 'https://example.com/evil.tgz'
      : 'https://registry.npmjs.org/example/-/example-1.0.0.tgz'
  const packages = { 'node_modules/example': { integrity, resolved } }
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }))
  return t.mock.method(globalThis, 'fetch', async (uri, opts) => {
    assert.equal(uri, resolved)
    assert.equal(opts.redirect, 'error')
    return new Response(data)
  })
}
for (const mode of ['invalid', 'remote', 'traversal'])
  test('package preparation blocks ' + mode, async (t) => {
    const { dir } = await fixture(t)
    const fn = await lock(t, dir, mode)
    await assert.rejects(hydrate({ dir }), /integrity|registry URL|unsupported dependency path/)
    if (mode === 'remote') assert.equal(fn.mock.callCount(), 0)
    await assert.rejects(readFile(join(dir, 'bad.js')))
  })
test('discovers nested TypeScript, bundles pinned imports without config execution and isolates assets', async (t) => {
  const { root, dir } = await fixture(t)
  const signal = new AbortController().signal
  await lock(t, dir)
  const [candidate] = await discover(root, signal)
  assert.equal(candidate.dir, dir)
  const site = await prepareSite({ candidate, signal, progress: () => {} })
  const script = await serve(site, '/__autotest__/main.js', false)
  assert.match(script.body.toString(), /App loaded/)
  assert.equal((await serve(site, '/profile', true)).body, site.html)
  for (const path of ['/../file.js', '/%2e%2e/outside.json', '/node_modules/example/index.js', '/.env'])
    assert.equal(await serve(site, path, false), undefined)
})
test(
  'live app runner reaches interactive controls in a sandboxed frontend',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME },
  async (t) => {
    const { root, dir } = await fixture(t)
    await writeFile(
      join(dir, 'index.html'),
      '<button aria-label="Open menu" aria-expanded="false" aria-controls="mobile">Toggle</button><div id="mobile" hidden>Menu open</div><script>document.querySelector("button").onclick=function(){mobile.hidden=!mobile.hidden;this.setAttribute("aria-expanded",String(!mobile.hidden))}</script>',
    )
    const checks = await runLive({ root, signal: new AbortController().signal })
    assert.equal(
      checks.find((c) => c.id === 'live-control-menu')?.status,
      'pass',
      JSON.stringify(checks.map((c) => c.summary)),
    )
    assert.ok(checks.find((c) => c.id === 'live-mobile')?.screenshot)
  },
)

test('prepares a nested public template, its source entry and clean page paths without project scripts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'autotest-template-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const signal = new AbortController().signal
  const dir = join(root, 'website')
  await mkdir(join(dir, 'src'), { recursive: true })
  await mkdir(join(dir, 'public'))
  await writeFile(join(dir, 'package.json'), '{"scripts":{"build":"exit 1"}}')
  await writeFile(
    join(dir, 'src', 'index.tsx'),
    "const label:string='Ready';document.getElementById('root').textContent=process.env.PUBLIC_URL+label",
  )
  await writeFile(
    join(dir, 'public', 'index.html'),
    '<link rel="icon" href="%PUBLIC_URL%/icon.png"><div id="root"></div>',
  )
  await writeFile(join(dir, 'public', 'about.html'), '<h1>About</h1>')
  const [candidate] = await discover(root, signal)
  const site = await prepareSite({ candidate, signal, progress: () => {} })
  assert.equal(site.dir, dir)
  assert.equal(site.rel, 'website/public')
  assert.match(site.html, /src="\/__autotest__\/main.js"/)
  assert.match(site.html, /href="\/icon.png"/)
  assert.match((await serve(site, '/__autotest__/main.js', false)).body.toString(), /Ready/)
  assert.equal((await serve(site, '/about', true)).body.toString(), '<h1>About</h1>')
  assert.equal(await serve(site, '/about', false), undefined)
  if (process.env.AUTOTEST_FIXTURE_CHROME) {
    const checks = await runLive({ root, signal, pages: ['/website/public', '/website/public/about.html'] })
    assert.equal(
      checks.find((c) => c.id === 'live-desktop')?.status,
      'pass',
      JSON.stringify(checks.map((c) => c.summary)),
    )
    assert.ok(checks.some((c) => c.id === 'live-page-/about.html' && c.status === 'pass'))
  }
})

test('reports an unavailable frontend when there is no browser entry point', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'autotest-none-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const checks = await runLive({ root, signal: new AbortController().signal })
  assert.equal(checks.find((c) => c.id === 'live-build')?.status, 'skip')
  assert.ok(!checks.some((c) => c.id === 'live-desktop'))
})
