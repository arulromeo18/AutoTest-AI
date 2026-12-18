import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { inspectContracts } from '../server/contracts.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'autotest-api-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

function spec(example) {
  const media = { schema: { $ref: '#/components/schemas/Order' }, example }
  const ok = { description: 'Success', content: { 'application/json': media } }
  return {
    openapi: '3.1.0',
    paths: { '/orders': { get: { responses: { 200: ok } } } },
    components: {
      schemas: { Order: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } },
    },
  }
}

test('checks local examples and regenerates a runnable, offline test using updated files', async (t) => {
  const root = await setup(t)
  const update = (data) => writeFile(join(root, 'openapi.json'), JSON.stringify(spec(data)))
  await update({ id: 1, private: 'never-embed-this' })
  const result = await inspectContracts({ root })
  assert.equal(result.endpoints, 1)
  assert.equal(result.checks[0].status, 'pass')
  assert.doesNotMatch(result.apiTests, /never-embed-this/)
  await writeFile(join(root, 'contracts.test.mjs'), result.apiTests)
  const run = () => promisify(execFile)(process.execPath, ['contracts.test.mjs'], { cwd: root })
  await run()
  await update({ id: 'a' })
  await assert.rejects(run(), (error) => /wrong value type/.test(error.stdout))
  await update({})
  assert.match((await inspectContracts({ root })).checks[0].evidence[0].detail, /required field id/)
})

test('reports missing responses and skips external references without making requests', async (t) => {
  const root = await setup(t)
  t.mock.method(globalThis, 'fetch', () => assert.fail('network request'))
  assert.deepEqual((await inspectContracts({ root })).checks, [])
  const doc = spec({ id: 3 })
  doc.paths['/orders'].post = {}
  doc.paths['/items'] = { $ref: 'https://example.com/never' }
  await writeFile(join(root, 'swagger.json'), JSON.stringify(doc))
  const { checks, endpoints } = await inspectContracts({ root })
  assert.equal(endpoints, 2)
  assert.equal(checks[0].status, 'fail')
  assert.match(checks[0].summary, /skipped/)
  assert.match(checks[0].evidence[0].detail, /POST \/orders/)
})
