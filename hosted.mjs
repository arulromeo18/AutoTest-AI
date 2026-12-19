import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'

export const appName = 'AutoTest AI'
export const historyId = 'autotest-ai'
export const ownerTheme = '#2247ba'
export function hostedSettings(env = process.env) {
  if (env.PILOT_HOSTED !== '1') return null
  const host = env.RENDER_EXTERNAL_HOSTNAME,
    key = env.PILOT_OWNER_KEY
  if (!/^[a-z0-9-]+\.onrender\.com$/i.test(host || '') || !key || key.length < 32 || key.length > 512)
    throw Error('Hosted mode needs the Render hostname and a generated owner key of at least 32 characters.')
  return { host, key, historyUrl: env.PILOT_HISTORY_URL }
}
const hash = (s) => createHash('sha256').update(s).digest()
const cookie = '__Host-autotest-ai'
export function ownerGate({ host, key }, onReset = () => {}) {
  const expected = hash(key)
  let session = '',
    until = 0,
    errors = 0,
    locked = 0,
    expiry
  function reset() {
    session = ''
    until = 0
    clearTimeout(expiry)
    onReset()
  }
  function authPage(res, bad) {
    res.writeHead(bad ? 401 : 200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AutoTest AI · Owner access</title>
<style>*{box-sizing:border-box}
body{margin:0;font:15px/1.6 system-ui,sans-serif;color:#152333;min-height:100dvh;display:grid;place-items:center;background:radial-gradient(ellipse at 90% 15%,#2247baad,transparent 70%),linear-gradient(125deg,#081827,#2247ba);padding:26px 0}
main{width:min(92%,448px);padding:clamp(24px,5vw,42px);border-radius:22px;background:white;box-shadow:0 24px 80px #0003}
h1{margin:24px 0 6px;letter-spacing:-1px;font-size:28px}strong{font-size:20px;display:flex;align-items:center;gap:10px;letter-spacing:-.7px;color:#2247ba}
small{color:#5e6d7a}p{color:#526377;margin:0 0 24px}label{font-weight:600;font-size:14px}input,button{width:100%;display:block;border-radius:10px;padding:13px;font:inherit;border:1px solid #cad2db}
input{margin:7px 0 14px}button{background:#2247ba;color:white;cursor:pointer;font-weight:630;border:0;margin-bottom:22px}button:hover{filter:brightness(.88)}
svg{width:34px;fill:none;stroke:currentColor;stroke-width:1.8}input:focus-visible{outline:2px solid #2247ba}[role=alert]{color:#a22121}</style>
<main><strong><svg viewBox="0 0 32 32"><rect x="5" y="13" width="22" height="16" rx="4"/><path d="M10 13V9a6 6 0 0 1 12 0v4M16 19v5"/></svg>AutoTest AI</strong>
<h1>Private workspace</h1><p>Sign in with the owner key from your Render service’s Environment page.</p>
${bad ? '<p role="alert">The key did not match. Try again.</p>' : ''}
<form method="post" action="/session"><label>Owner key<input type="password" required name="key" autocomplete="current-password" maxlength="512" placeholder="Enter your private key"></label><button>Open dashboard &nbsp; →</button></form>
<small>Owner access only · Sessions last one hour</small></main></html>`)
  }
  return async function authenticate(req, res) {
    const reject = (code = 403) => {
      res.writeHead(code)
      res.end('Owner access required.')
      return false
    }
    if (req.url === '/healthz' && req.method === 'GET') {
      res.end(appName + ' online')
      return false
    }
    const origin = 'https://' + host
    if (
      req.headers.host !== host ||
      req.headers['x-forwarded-proto']?.split(',')[0].trim() !== 'https' ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return reject()
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== origin) return reject()
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    const now = Date.now()
    const authorized =
      now < until && !!session && req.headers.cookie?.split(/;\s*/).includes(cookie + '=' + session)
    if (req.method === 'POST' && req.url === '/session') {
      if (locked > now) return reject(429)
      if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return reject()
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 4096) return reject(413)
      }
      if (!timingSafeEqual(expected, hash(new URLSearchParams(raw).get('key') || ''))) {
        if (++errors >= 8) {
          locked = now + 60000
          errors = 0
        }
        authPage(res, true)
        return false
      }
      errors = 0
      reset()
      session = randomBytes(32).toString('hex')
      until = now + 3600000
      expiry = setTimeout(reset, 3600000)
      expiry.unref()
      res.writeHead(303, {
        Location: '/',
        'Set-Cookie': cookie + '=' + session + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600',
      })
      res.end()
      return false
    }
    if (!authorized) {
      if (req.method === 'GET' && req.url === '/') {
        authPage(res, false)
        return false
      }
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Your session expired. Reload and sign in again.' }))
      return false
    }
    if (req.method === 'POST' && req.url === '/logout') {
      reset()
      res.writeHead(303, {
        Location: '/',
        'Set-Cookie': cookie + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0',
      })
      res.end()
      return false
    }
    return true
  }
}
