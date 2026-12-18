import assert from 'node:assert/strict'
import { once } from 'node:events'
import { buffer } from 'node:stream/consumers'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import yazl from 'yazl'
import { app } from '../server/index.mjs'
import { createStore } from '../server/store.mjs'

async function repository(responses, name, sha, files) {
  const zip = new yazl.ZipFile()
  for (const [path, source] of Object.entries(files)) {
    zip.addBuffer(Buffer.from(source), 'snapshot/' + path)
  }
  zip.end()
  const api = 'https://api.github.com/repos/' + name
  responses.set(api, Response.json({ private: false, default_branch: 'main' }))
  responses.set(api + '/commits?per_page=1&sha=main', Response.json([{ sha }]))
  responses.set(
    'https://codeload.github.com/' + name + '/zip/' + sha,
    new Response(await buffer(zip.outputStream)),
  )
  return { name, sha, url: 'https://github.com/' + name }
}

function liveCheck(report, id, expected) {
  const live = report.checks.filter((c) => c.id.startsWith('live-'))
  const check = live.find((c) => c.id === id)
  assert.equal(check?.status, expected, live.map((c) => c.id + ': ' + c.summary).join('\n'))
  return check
}

test(
  'submitting only repository URLs runs each imported app and saves its own browser evidence',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME, timeout: 180_000 },
  async (t) => {
    for (const key of ['AUTOTEST_LIVE', 'AUTOTEST_RUNNER', 'AUTOTEST_CHROME', 'OLLAMA_MODEL']) {
      const previous = process.env[key]
      delete process.env[key]
      if (previous !== undefined)
        t.after(() => {
          process.env[key] = previous
        })
    }

    const responses = new Map()
    const library = await repository(responses, 'reading-club/library', 'a'.repeat(40), {
      'index.html': `<h1>Club library</h1>
        <button aria-expanded="false" aria-controls="catalog">Menu</button>
        <nav id="catalog" hidden>New releases</nav><script src="/menu.js"></script>`,
      'menu.js': `const panel = document.querySelector('#catalog')
        document.querySelector('button').onclick = function () {
          panel.hidden = !panel.hidden
          this.setAttribute('aria-expanded', String(!panel.hidden))
        }`,
    })
    const weather = await repository(responses, 'weather-lab/forecast', 'b'.repeat(40), {
      'Weather app/frontend/index.html':
        '<div id="root"></div><script type="module" src="/main.ts"></script>',
      'Weather app/frontend/main.ts': `const message: string = 'Something went wrong'
        document.querySelector('#root')!.innerHTML = '<h1>' + message + '</h1>'`,
    })

    // The client uses real HTTP. Only the remote GitHub responses are fixtures.
    const client = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url) => {
      const response = responses.get(url)
      assert.ok(response, 'Unexpected fetch: ' + url)
      responses.delete(url)
      return response
    })
    const db = createStore(':memory:')
    const server = app(db).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve))
      db.close()
    })
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/scans'
    async function request(path, data) {
      const response = await client(endpoint + path, {
        method: data ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(10_000),
      })
      const result = await response.json()
      assert.equal(response.status, data ? 202 : 200, result.error)
      return result
    }
    async function finished(id, repo) {
      const limit = Date.now() + 150_000
      for (;;) {
        const { job, report, plan } = await request('/' + id)
        if (['running', 'queued'].includes(job.state)) {
          assert.ok(Date.now() < limit, 'Timed out at ' + job.stage)
          await delay(200)
          continue
        }
        assert.equal(job.state, 'done', job.stage)
        assert.equal(job.progress, 100)
        assert.equal(job.name, repo.name)
        assert.equal(report.fullName, repo.name)
        assert.equal(report.sha, repo.sha)
        assert.equal(report.url, repo.url)
        assert.ok(Array.isArray(plan))
        return report
      }
    }

    const first = await request('', { url: library.url })
    const second = await request('', { url: weather.url })
    assert.notEqual(first.id, second.id)
    const [working, broken] = await Promise.all([finished(first.id, library), finished(second.id, weather)])
    assert.equal(responses.size, 0)
    liveCheck(working, 'live-desktop', 'pass')
    liveCheck(working, 'live-mobile', 'pass')
    const menu = liveCheck(working, 'live-control-menu', 'pass')
    assert.match(menu.screenshot, /^data:image\/jpeg;base64,\/9j\//)
    assert.equal(liveCheck(broken, 'live-build', 'pass').evidence[0].file, 'Weather app/frontend/index.html')
    const error = liveCheck(broken, 'live-desktop', 'fail')
    assert.match(error.summary, /error screen/i)
    assert.match(error.screenshot, /^data:image\/jpeg;base64,\/9j\//)
    assert.ok(!broken.checks.some((c) => c.id === menu.id))
    assert.ok(broken.counts.fail > working.counts.fail)

    const { jobs } = await request('')
    assert.ok(jobs[1].browserChecks >= 3)
    assert.equal(jobs[0].browserChecks, 2)
    assert.deepEqual(
      jobs.map((job) => job.id),
      [second.id, first.id],
    )
    assert.deepEqual(await request('/' + first.id + '/json'), working)
    assert.deepEqual(await request('/' + second.id + '/json'), broken)
  },
)
