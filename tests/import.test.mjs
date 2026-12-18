import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buffer } from 'node:stream/consumers'
import yazl from 'yazl'
import { importRepo, parseRepo } from '../server/import.mjs'

const url = 'https://github.com/owner/example'
const sha = '1ab34'.repeat(8)

async function fixture(entries = [['root/src/main.js', 'test']]) {
  const zip = new yazl.ZipFile()
  for (const [name, contents, options] of entries) {
    if (name.endsWith('/')) zip.addEmptyDirectory(name)
    else zip.addBuffer(Buffer.from(contents), name, options)
  }
  zip.end()
  return buffer(zip.outputStream)
}

async function prepare(t, response) {
  const workDir = await mkdtemp(join(tmpdir(), 'autotest-import-'))
  t.after(() => rm(workDir, { force: true, recursive: true, maxRetries: 3 }))
  const requests = []
  const events = []
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(options.redirect, 'manual')
    requests.push(target)
    switch (requests.length) {
      case 1:
        return Response.json({ private: false, default_branch: 'main' })
      case 2:
        return Response.json([{ sha }])
      case 3:
        return response
      default:
        assert.fail('Unexpected request')
    }
  })
  const run = (overrides = {}) =>
    importRepo({
      url,
      workDir,
      onProgress: (n, text) => events.push({ n, text }),
      ...overrides,
    })
  return { run, requests, workDir, events }
}

test('canonicalizes repository links without accepting arbitrary hosts or ambiguous paths', () => {
  const expected = { owner: 'owner', repo: 'example', fullName: 'owner/example', url }
  for (const input of [
    url,
    'github.com/owner/example.git/',
    url + '?tab=readme-ov-file',
    url + '/tree/release/one',
  ]) {
    assert.deepEqual(parseRepo(input), expected)
  }
  for (const input of [
    3,
    null,
    '',
    'https://github.com',
    'https://github.com.evil.net/owner/example',
    'https://github.com@site.com/owner/example',
    'https://api.github.com/owner/example',
    'https://github.com/owner/../example',
    'https://github.com/owner/.git',
    url + '/blob/main/file.js',
    url + '/tree/%2E%2E/file',
    url + '/tree/bad%00name',
  ])
    assert.throws(() => parseRepo(input), /GitHub/)
})

test('resolves the default commit, strips only the enclosing folder, skips links and cleans the ZIP', async (t) => {
  const archive = await fixture([
    ['repo-sha/'],
    ['repo-sha/.github/'],
    ['repo-sha/.github/action.yml', 'hello'],
    ['repo-sha/src/main.py', 'π'],
    ['repo-sha/link', '../../outside', { mode: 0o120777 }],
  ])
  const { run, events, requests } = await prepare(t, new Response(archive))
  const result = await run()
  assert.deepEqual(requests, [
    'https://api.github.com/repos/owner/example',
    'https://api.github.com/repos/owner/example/commits?per_page=1&sha=main',
    'https://codeload.github.com/owner/example/zip/' + sha,
  ])
  assert.deepEqual(result, {
    root: result.root,
    fullName: 'owner/example',
    url,
    branch: 'main',
    sha,
    files: 2,
    bytes: 7,
    skippedLinks: 1,
  })
  assert.deepEqual(await readdir(join(result.root, '..')), ['source'])
  assert.deepEqual((await readdir(result.root)).sort(), ['.github', 'src'])
  assert.equal(await readFile(join(result.root, 'src', 'main.py'), 'utf8'), 'π')
  assert.equal(events.at(-1).n, 100)
  assert.match(events.at(-1).text, /skipped 1/)
})

test('branch names with slashes remain a single API argument', async (t) => {
  const { run, requests } = await prepare(t, new Response(await fixture()))
  const result = await run({ url: url + '/tree/release/v2/' })
  assert.equal(result.branch, 'release/v2')
  assert.equal(result.url, url)
  assert.match(requests[1], /sha=release%2Fv2$/)
})

test('cancels before contacting GitHub or writing files', async (t) => {
  const { run, requests, workDir } = await prepare(t)
  await assert.rejects(run({ signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(requests, [])
  assert.deepEqual(await readdir(workDir), [])
})

test('aborting mid-import removes the staging directory', async (t) => {
  const controller = new AbortController()
  const { run, workDir } = await prepare(t, new Response(await fixture()))
  await assert.rejects(
    run({
      signal: controller.signal,
      onProgress: (percent) => {
        if (percent === 55) controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(workDir), [])
})

test('rejects redirects and oversized downloads before unpacking', async (t) => {
  for (const [response, pattern] of [
    [Response.redirect('https://example.org/'), /redirected/],
    [new Response('small', { headers: { 'Content-Length': 1024 ** 3 + 1 } }), /1 GiB/],
    [new Response(null, { status: 404 }), /could not find/],
    [new Response(null, { status: 429 }), /limited access/],
  ])
    await t.test(String(pattern), async (sub) => {
      const { run, requests, workDir } = await prepare(sub, response)
      await assert.rejects(run(), pattern)
      assert.equal(requests.length, 3)
      assert.deepEqual(await readdir(workDir), [])
    })
})

test('rejects unsafe ZIP entries and corrupt or excessive expanded data with no partial import', async (t) => {
  const invalidPath = await fixture([['repo/xx/danger', 'bad']])
  const traversal = Buffer.from(invalidPath.toString('latin1').replaceAll('repo/xx/', 'repo/../'), 'latin1')
  const excessive = await fixture()
  const signature = Buffer.from('504b0102', 'hex')
  excessive.writeUInt32LE(3 * 1024 ** 3 + 1, excessive.indexOf(signature) + 24)
  const corrupt = await fixture()
  corrupt.writeUInt32LE(0, corrupt.indexOf(signature) + 16)
  for (const [name, archive, pattern] of [
    ['traversal', traversal, /archive/],
    ['device name', await fixture([['root/aux.txt', 'x']]), /archive/],
    ['alternate data stream', await fixture([['root/main.js:contents', 'x']]), /archive/],
    [
      'different prefixes',
      await fixture([
        ['a/first', '1'],
        ['b/second', '2'],
      ]),
      /archive/,
    ],
    [
      'duplicate entry',
      await fixture([
        ['a/file', '1'],
        ['a/file', '2'],
      ]),
      /archive/,
    ],
    ['expanded size', excessive, /3 GiB/],
    ['checksum mismatch', corrupt, /archive/],
    ['empty project', await fixture([['root/']]), /no regular files/],
  ])
    await t.test(name, async (sub) => {
      const { run, workDir } = await prepare(sub, new Response(archive))
      await assert.rejects(run(), pattern)
      assert.deepEqual(await readdir(workDir), [])
    })
})
