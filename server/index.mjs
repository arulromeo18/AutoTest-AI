import { ownerGate, hostedSettings } from '../hosted.mjs'
import { openHistory, historyRequest } from '../history.mjs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extname } from 'node:path'
import { createStore } from './store.mjs'
import { createQueue } from './jobs.mjs'
import { demo } from './demo.mjs'
import { pdf } from './pdf.mjs'
import { answer, planFor, promptFor } from './reports.mjs'

const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}
const dist = new URL('../dist/', import.meta.url)
async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw Error('Use JSON for this request.')
  let text = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    text += part
    if (text.length > 5000) throw Error('That input is too long.')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw Error('Invalid request.')
  }
}

export function app(db, importer, hosted = null, archive = null) {
  const gate = hosted && ownerGate(hosted)
  const queue = createQueue(db, importer, !!hosted)
  return createServer(async (req, res) => {
    const send = (status, data, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
      res.end(type === 'application/json' ? JSON.stringify(data) : data)
    }
    const error = (code, message) => send(code, { error: message })
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    res.setHeader('Cache-Control', 'no-store')
    const host = req.headers.host
    if (gate) {
      try {
        if (!(await gate(req, res))) return
        if (await historyRequest(req, res, archive)) return
      } catch {
        if (!res.headersSent) res.writeHead(400)
        return res.end()
      }
    } else if (
      !['localhost', '127.0.0.1'].some((h) => host === h + ':' + req.socket.localPort) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return error(403, 'Use the local AutoTest address.')
    try {
      const path = req.url.split('?')[0],
        method = req.method
      if (!path.startsWith('/api/')) {
        if (
          method !== 'GET' ||
          !(path === '/' || /^\/(?:assets\/)?[a-z0-9_-]+\.(html|js|css|svg|woff2)$/i.test(path))
        )
          return error(404, 'Page not found.')
        const name = path === '/' ? 'index.html' : path.slice(1)
        const file = await readFile(new URL(name, dist)).catch(() => null)
        return file
          ? send(
              200,
              hosted && name === 'index.html'
                ? file.toString().replace('<html ', '<html data-hosted="1" ')
                : file,
              types[extname(name)],
            )
          : error(404, 'Build the application first with npm run build.')
      }
      if (path === '/api/scans') {
        if (method === 'GET')
          return send(200, {
            jobs: db.list(),
            model: process.env.OLLAMA_MODEL || null,
            runner: !hosted && process.env.AUTOTEST_RUNNER === 'docker',
            live: !hosted && process.env.AUTOTEST_LIVE !== 'off',
          })
        if (method === 'POST') {
          try {
            return send(202, queue.submit((await body(req))?.url))
          } catch (err) {
            return error(400, err.message)
          }
        }
      }
      if (path === '/api/health' && method === 'GET') return send(200, { service: 'autotest-ai' })
      if (path === '/api/scans/demo/replay' && method === 'GET')
        return send(200, JSON.parse(await readFile(new URL('./replay-demo.json', import.meta.url), 'utf8')))
      const match =
        /^\/api\/scans\/(demo|[a-f0-9-]{36})(?:\/(cancel|pdf|json|ask|plan|pages|tests|prompts))?$/.exec(path)
      if (!match) return error(404, 'Page not found.')
      const [, id, action] = match
      const job = id === 'demo' ? { id, state: 'done', name: demo.fullName } : db.read(id)
      if (!job) return error(404, 'This analysis is no longer available.')
      if (method === 'POST' && action === 'cancel')
        return queue.cancel(id) ? send(200, { ok: true }) : error(409, 'The scan has already stopped.')
      if (method === 'DELETE' && !action && id !== 'demo') {
        if (['running', 'queued'].includes(job.state)) return error(409, 'Stop this analysis first.')
        db.remove(id)
        return send(200, { ok: true })
      }
      const report = id === 'demo' ? demo : db.report(id)
      if (method === 'GET' && !action) return send(200, { job, report, plan: report ? planFor(report) : [] })
      if (!report) return error(409, 'The report isn’t ready yet.')
      if (method === 'POST' && action === 'ask') {
        const question = (await body(req).catch(() => null))?.question
        if (typeof question !== 'string' || !question.trim() || question.length > 600)
          return error(400, 'Ask a question in 600 characters or less.')
        const controller = new AbortController()
        res.on('close', () => controller.abort())
        return send(200, await answer(report, question, controller.signal))
      }
      if (method === 'GET' && action) {
        const download = (name, data, type) => {
          res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"')
          send(200, data, type)
        }
        const base = job.name.replace('/', '-') + '-' + report.sha.slice(0, 7)
        if (action === 'pdf') return download(base + '.pdf', await pdf(report, job), 'application/pdf')
        if (action === 'json') return download(base + '.json', report, 'application/json')
        if (action === 'prompts') return download(base + '-fixes.txt', promptFor(report), 'text/plain')
        if (action === 'plan')
          return download(
            base + '-test-plan.txt',
            planFor(report)
              .map((c, i) =>
                [`${i + 1}. ${c.title}`, c.targets?.join(', '), c.action, 'Expected: ' + c.expected]
                  .filter(Boolean)
                  .join('\n'),
              )
              .join('\n\n'),
            'text/plain',
          )
        if (action === 'tests' && report.apiTests)
          return download('contracts.test.mjs', report.apiTests, 'text/plain')
        if (action === 'pages' && report.pageTests)
          return download('pages.spec.mjs', report.pageTests, 'text/plain')
      }
      error(404, 'Action not available.')
    } catch (err) {
      console.error(err)
      if (!res.headersSent) error(500, 'Something went wrong. Check the local server log and try again.')
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 4317)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Choose a valid PORT in .env.')
  const hosted = hostedSettings()
  const address = hosted ? 'https://' + hosted.host : 'http://127.0.0.1:' + port
  const open = () => {
    console.log('AutoTest AI is ready at ' + address)
    if (process.argv.includes('--open') && process.platform === 'win32') {
      spawn('explorer.exe', [address], { windowsHide: true, stdio: 'ignore' })
        .on('error', () => console.log('Open ' + address + ' in a browser.'))
        .unref()
    }
  }
  const running = hosted
    ? null
    : await fetch(address + '/api/health', {
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
      })
        .then((r) => r.json())
        .catch(() => null)
  if (running?.service === 'autotest-ai') open()
  else {
    if (hosted) {
      delete process.env.OLLAMA_MODEL
      delete process.env.AUTOTEST_RUNNER
      process.env.AUTOTEST_LIVE = 'off'
      process.env.AUTOTEST_LAYOUT = 'off'
    }
    const dir = new URL(hosted ? '../.hosted/' : '../.autotest/', import.meta.url)
    await mkdir(dir, { recursive: true })
    const archive = await openHistory(hosted)
    const db = createStore(fileURLToPath(new URL('history.sqlite', dir)), archive)
    const server = app(db, undefined, hosted, archive)
    server.listen(port, hosted ? '0.0.0.0' : '127.0.0.1', open)
    for (const signal of ['SIGTERM', 'SIGINT'])
      process.once(signal, async () => {
        server.close()
        await archive?.close()
        db.close()
        process.exit(0)
      })
  }
}
