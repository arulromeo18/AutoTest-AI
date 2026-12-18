import test from 'node:test'
import assert from 'node:assert/strict'
import { enrich, planFor, answer } from '../server/reports.mjs'
import { demo } from '../server/demo.mjs'

test('local AI receives the report digest and can suggest scenarios without changing outcomes', async (t) => {
  process.env.OLLAMA_MODEL = 'fixture'
  const report = structuredClone(demo)
  const signal = new AbortController().signal
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    const payload = JSON.parse(req.body)
    assert.equal(payload.model, 'fixture')
    assert.doesNotMatch(req.body, /Cart.tsx|a3f8c21|screenshot/)
    const content = payload.format
      ? JSON.stringify({
          summary: 'Check the cart.',
          score: 100,
          cases: [
            { title: 'Test the cart', action: 'Click', expected: 'New page', untrusted: 'ignored' },
            { title: 'just a title' },
          ],
        })
      : 'Cart finding'
    return Response.json({ message: { content } })
  })
  await enrich(report, signal)
  assert.equal(report.score, demo.score)
  assert.equal(report.aiSummary, 'Check the cart.')
  assert.deepEqual(report.aiCases, [{ title: 'Test the cart', action: 'Click', expected: 'New page' }])
  assert.equal(planFor(report)[0].action, 'Click')
  assert.equal((await answer(report, 'Cart?', signal)).text, 'Cart finding')
})
test('unavailable model retains lookup', async (t) => {
  process.env.OLLAMA_MODEL = 'missing'
  t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unavailable')))
  const reply = await answer(demo, 'What should I fix first?', new AbortController().signal)
  assert.equal(reply.source, 'Report lookup')
  assert.match(reply.text, /checkout/i)
})
