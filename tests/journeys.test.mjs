import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { runJourneys } from '../server/journeys.mjs'

const origin = 'https://app.invalid'

test('cancelled browser run never opens a page', async () => {
  const signal = AbortSignal.abort()
  await assert.rejects(runJourneys({ newPage: () => assert.fail(), signal }), { name: 'AbortError' })
})

test(
  'verifies list changes, distinguishes duplicate rows and leaves server writes unverified',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME },
  async (t) => {
    const list = (action) => `<main>
      <input type="search" aria-label="Search" oninput="for(const li of document.querySelectorAll('li')) li.hidden=!li.textContent.includes(this.value)">
      <ul id="tasks"><li>Read</li><li>Exercise</li></ul>
      <form onsubmit="event.preventDefault(); ${action}">
        <input id="task" placeholder="New task"><button>Add task</button>
      </form>
    </main>`
    const append =
      "document.getElementById('tasks').appendChild(document.createElement('li')).textContent=document.getElementById('task').value;"
    const map = await offlineApp(
      t,
      {
        '/': list(append),
        '/duplicate': list(append + append).replace('>Read<', '>Learn<'),
        '/remote': list("fetch('/save',{method:'POST'}).catch(()=>{})").replace('>Read<', '>Books<'),
      },
      ['/duplicate', '/remote'],
    )
    for (const [id, status] of Object.entries({
      'live-control-filter': 'pass',
      'live-control-add': 'pass',
      'live-control-add-/duplicate': 'warn',
      'live-control-add-/remote': 'skip',
    }))
      assert.equal(
        map.get(id)?.status,
        status,
        JSON.stringify([...map.values()].map((c) => [c.id, c.summary])),
      )
    assert.match(map.get('live-control-add-/remote').summary, /blocked/)
  },
)

async function offlineApp(t, fixtures, pages = []) {
  const browser = await chromium.launch({ executablePath: process.env.AUTOTEST_FIXTURE_CHROME })
  t.after(() => browser.close())
  const requests = []
  const stages = []
  async function newPage(viewport) {
    const context = await browser.newContext({
      viewport,
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    await context.route('**/*', (route) => {
      const req = route.request(),
        url = new URL(req.url())
      requests.push([url.origin, req.method(), url.pathname])
      const html = fixtures[url.pathname]
      if (!html) return route.abort()
      return route.fulfill({ body: html, contentType: 'text/html' })
    })
    return context.newPage()
  }
  const result = await runJourneys({
    newPage,
    origin,
    pages,
    onProgress: (n) => stages.push(n),
  })
  assert.equal(browser.contexts().length, 0)
  assert.ok(
    requests.every(
      ([host, method, path]) => host === origin && method === 'GET' && Object.hasOwn(fixtures, path),
    ),
  )
  assert.equal(stages[0], 0)
  assert.equal(stages.at(-1), 100)
  assert.deepEqual(
    stages,
    [...stages].sort((a, b) => a - b),
  )
  const map = new Map(result.checks.map((c) => [c.id, c]))
  assert.equal(map.size, result.checks.length)
  return map
}

test(
  'an offline Chromium run checks pages, follows real links and exercises safe controls',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME },
  async (t) => {
    const fixtures = {
      '/': '<style>body{min-width:620px}</style><a href="https://example.org">Outside</a><a href="/delete">Delete</a><a href="/login">Open login</a>',
      '/login': `<h1>Login</h1>
      <form novalidate><input type=email><input type=password>
      <button type=button id="toggle" onclick="const el=document.querySelectorAll('input')[1]; el.type=el.type==='text'?'password':'text'; this.innerText=el.type==='text'?'Hide password':'Show password'">Show password</button>
      <button type=button>Forgot password?</button><button type=submit>Sign in</button></form>
      <script>document.querySelector('form').onsubmit=ev=>{ev.preventDefault();document.querySelector('input').setAttribute('aria-invalid','true')}</script>`,
      '/private': '<script>location.replace("/login")</script>',
      '/contact': '<form><input required><button type="submit">Send</button></form>',
      '/error': '<h1>Something went wrong</h1>',
      '/blank': '<div></div>',
      '/same':
        '<style>body{min-width:620px}</style><a href="https://example.org">Outside</a><a href="/delete">Delete</a><a href="/login">Open login</a>',
      '/panel': `<h1>Options</h1><button type=button onclick="this.setAttribute('aria-expanded','true')">Menu</button>`,
    }
    const map = await offlineApp(t, fixtures, [
      ...Object.keys(fixtures),
      '/login/',
      '/delete',
      '/vote',
      '/api/something',
      '/contact?x',
      '//example.org',
    ])
    for (const [id, status] of Object.entries({
      'live-desktop': 'pass',
      'live-mobile': 'warn',
      'live-link-/login': 'pass',
      'live-page-/login': 'pass',
      'live-form-/login': 'pass',
      'live-password-/login': 'pass',
      'live-control-/login': 'warn',
      'live-page-/private': 'skip',
      'live-form-/contact': 'pass',
      'live-page-/blank': 'fail',
      'live-page-/error': 'fail',
      'live-page-/same': 'skip',
      'live-control-/panel': 'pass',
    }))
      assert.equal(
        map.get(id)?.status,
        status,
        JSON.stringify([...map.values()].map((c) => [c.id, c.status, c.summary])),
      )
    assert.match(map.get('live-desktop').screenshot, /^data:image\/jpeg;base64,/)
    assert.match(map.get('live-mobile').evidence[0].detail, /390/)
  },
)

test(
  'discovers nested pages at runtime and checks actual panel visibility and blank form feedback',
  { skip: !process.env.AUTOTEST_FIXTURE_CHROME },
  async (t) => {
    const map = await offlineApp(t, {
      '/': `<h1>Library</h1>
      <a href="/browse">Browse</a><a href="/browse">Browse books</a>
      <a href="/help" onclick="event.preventDefault()">Broken link</a>
      <a href="/leave?token=test">Query</a><a href="/clear">Clear</a>
      <a href="/download" download>Download</a>
      <details><summary>When are returns due?</summary>Within two weeks</details>
      <button aria-controls="room" aria-expanded="false" onclick="room.hidden=!room.hidden;this.setAttribute('aria-expanded',!room.hidden)">Chat</button>
      <div id="room" hidden>Ask a librarian</div>
      <form method="post" action="/write"><select required><option value="">Choose a branch</option></select><button>Continue</button></form>
      <form><input required value="private"><button>Continue</button></form>`,
      '/browse': `<h1>Browse</h1><a href="/help">Help</a>
      <script>document.body.insertAdjacentHTML('beforeend','<a href="/latest">New arrivals</a>')</script>
      <button role="tab" aria-selected="false" aria-controls="list" onclick="list.hidden=false;this.setAttribute('aria-selected','true')">Fiction</button>
      <section role="tabpanel" id="list" hidden>Stories</section>
      <button aria-controls="faq" aria-expanded="false" onclick="faq.hidden=!faq.hidden;this.setAttribute('aria-expanded',!faq.hidden)">Can I borrow books?</button>
      <div id="faq" hidden>Yes</div>`,
      '/help': `<h1>Help</h1>
      <button aria-controls="missing" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">Opening hours</button>
      <div id="missing" hidden>9am to 5pm</div>`,
      '/latest': `<h1>New arrivals</h1>
      <button role="tab" aria-selected="false" aria-controls="old" onclick="this.setAttribute('aria-selected','true')">Last month</button>
      <div id="old" hidden>Books</div>
      <button onclick="filters.hidden=false">Show filters</button><p id="filters" hidden>By language</p>`,
    })
    for (const [id, status] of Object.entries({
      'live-control-chat': 'pass',
      'live-control-details': 'pass',
      'live-form': 'pass',
      'live-form-2': 'skip',
      'live-link-/browse': 'pass',
      'live-link-/help': 'warn',
      'live-link-/latest': 'pass',
      'live-page-/latest': 'pass',
      'live-control-panel-/browse': 'pass',
      'live-control-tab-/browse': 'pass',
      'live-control-panel-/help': 'warn',
      'live-control-tab-/latest': 'warn',
      'live-control-/latest': 'pass',
    }))
      assert.equal(
        map.get(id)?.status,
        status,
        JSON.stringify([...map.values()].map((c) => [c.id, c.status, c.summary])),
      )
    assert.match(map.get('live-link-/latest').evidence[0].detail, /\/browse/)
    assert.match(map.get('live-control-tab-/browse').title, /Fiction/)
    assert.doesNotMatch(JSON.stringify([...map.values()].map((c) => c.evidence)), /private/)
  },
)
