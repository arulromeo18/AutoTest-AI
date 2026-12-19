import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { hostedSettings, ownerGate } from '../hosted.mjs'
import { postgresOptions, openHistory } from '../history.mjs'

const host = 'test.onrender.com',
  key = randomBytes(32).toString('hex')
const config = { PILOT_HOSTED: '1', RENDER_EXTERNAL_HOSTNAME: host, PILOT_OWNER_KEY: key }
test('Local by default, private hosted mode requires both a Render host and owner key', async () => {
  assert.equal(hostedSettings({}), null)
  assert.throws(() => hostedSettings({ ...config, PILOT_OWNER_KEY: '' }))
  assert.throws(() => hostedSettings({ ...config, RENDER_EXTERNAL_HOSTNAME: 'localhost' }))
  assert.equal(await openHistory(hostedSettings(config)), null)
  const uri = new URL('postgresql://example.invalid/db')
  uri.username = 'test'
  uri.password = key
  uri.search = '?sslmode=disable'
  const options = postgresOptions(uri.href)
  assert.equal(options.ssl.rejectUnauthorized, true)
  assert.equal(options.max, 1)
})
test('Owner sessions replace old sessions, expire and reject cross-origin writes', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const gate = ownerGate(hostedSettings(config))
  const request = async (url, method = 'GET', cookie = '', origin = 'https://' + host) => {
    const req = Object.assign(Readable.from(['key=' + key]), {
      method,
      url,
      headers: {
        host,
        cookie,
        origin,
        'x-forwarded-proto': 'https',
        'content-type': 'application/x-www-form-urlencoded',
      },
    })
    const result = {}
    result.authorized = await gate(req, {
      setHeader() {},
      writeHead(code, headers) {
        result.code = code
        result.cookie = headers?.['Set-Cookie']?.split(';')[0]
      },
      end() {},
    })
    return result
  }
  assert.equal((await request('/api/state')).code, 401)
  const first = await request('/session', 'POST')
  assert.equal(first.code, 303)
  const second = await request('/session', 'POST')
  assert.equal((await request('/api/state', 'GET', first.cookie)).code, 401)
  assert.equal((await request('/api/state', 'GET', second.cookie)).authorized, true)
  assert.equal((await request('/logout', 'POST', second.cookie, 'https://example.invalid')).code, 403)
  now += 3600001
  assert.equal((await request('/api/state', 'GET', second.cookie)).code, 401)
})
