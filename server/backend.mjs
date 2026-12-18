import childProcess from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { opendir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const maxRequest = 256 * 1024
const maxResponse = 1024 * 1024
const omit = new Set([
  'node_modules',
  'dist',
  'build',
  'vendor',
  'coverage',
  'fixtures',
  'examples',
  'tests',
  'test',
])

// Only consider ordinary JavaScript entry files, never an npm lifecycle script.
async function detect(root, signal) {
  const queue = ['']
  let seen = 0
  while (queue.length && seen < 8000) {
    signal?.throwIfAborted()
    const folder = queue.shift()
    const dir = path.join(root, folder)
    const files = new Set()
    for await (const item of await opendir(dir)) {
      if (++seen > 8000) break
      if (item.isFile()) files.add(item.name)
      if (
        item.isDirectory() &&
        !item.name.startsWith('.') &&
        !omit.has(item.name) &&
        folder.split('/').length < 6 &&
        !/[\\\r\n]/.test(item.name)
      ) {
        queue.push(folder ? folder + '/' + item.name : item.name)
      }
    }
    if (!files.has('package.json')) continue
    let manifest
    try {
      const location = path.join(dir, 'package.json')
      if ((await stat(location)).size > 512 * 1024) continue
      manifest = JSON.parse(await readFile(location, 'utf8'))
    } catch {
      continue
    }
    const deps = manifest?.dependencies || {}
    if (
      !['express', 'fastify', 'koa', '@hapi/hapi', '@nestjs/core', 'hono'].some((name) =>
        Object.hasOwn(deps, name),
      )
    )
      continue
    const start =
      typeof manifest.scripts?.start === 'string'
        ? manifest.scripts.start.match(/^node\s+(?:\.\/)?([\w./-]+)$/)?.[1]
        : null
    const names = [
      start,
      manifest.main,
      'server.js',
      'index.js',
      'app.js',
      'src/server.js',
      'src/index.js',
      'src/app.js',
      'server.mjs',
      'index.mjs',
      'server.cjs',
      'index.cjs',
    ]
    for (const name of names) {
      if (typeof name !== 'string' || name.length > 180 || !/^(?:[\w-]+\/)*[\w-]+\.[cm]?js$/.test(name))
        continue
      const entry = path.join(dir, name)
      if (!(await stat(entry).catch(() => null))?.isFile()) continue
      if ((await realpath(entry)) !== entry) continue
      return {
        dir,
        folder,
        name,
        lock: files.has('package-lock.json'),
        mongo: !!(deps.mongoose || deps.mongodb),
      }
    }
    return { dir, folder }
  }
}

// No container log or stderr is ever forwarded to the user or interpreted as a command.
async function docker(args, signal, input = '') {
  signal?.throwIfAborted()
  const child = childProcess.spawn('docker', args, { windowsHide: true, shell: false })
  const kill = () => child.kill('SIGKILL')
  const timeout = setTimeout(kill, 8000)
  signal?.addEventListener('abort', kill, { once: true })
  let output = '',
    failed = false
  try {
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text) => {
      if (output.length + text.length > 1500000) {
        failed = true
        kill()
      } else output += text
    })
    child.stdin.on('error', () => {})
    const code = await new Promise((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', resolve)
      child.stdin.end(input)
    })
    signal?.throwIfAborted()
    if (code !== 0 || failed) throw Error('Container command failed.')
    return output.trim()
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', kill)
  }
}

// This fixed helper runs *inside* the Node container. The request is data on
// stdin. The destination is always the container's own loopback interface.
async function sendLocal() {
  const http = require('node:http')
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) input += chunk
  const { method, path, headers, body } = JSON.parse(input)
  const req = http.request({ hostname: '127.0.0.1', port: 5000, method, path, headers }, (res) => {
    let length = 0
    const parts = []
    res.on('data', (chunk) => {
      if ((length += chunk.length) > 1024 * 1024) process.exit(1)
      parts.push(chunk)
    })
    res.on('end', () => {
      process.stdout.write(
        JSON.stringify({
          status: res.statusCode,
          contentType: res.headers['content-type'],
          body: Buffer.concat(parts).toString('base64'),
        }),
      )
    })
  })
  req.setTimeout(3000, () => req.destroy())
  req.on('error', () => process.exit(1))
  req.end(Buffer.from(body, 'base64'))
}

function requestChannel(name, signal) {
  let calls = 0,
    pending = 0
  return async ({ method = 'GET', path, headers = {}, body = Buffer.alloc(0) }) => {
    if (
      !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ||
      typeof path !== 'string' ||
      !/^\/(?!\/)/.test(path) ||
      path.length > 4096 ||
      /[\u0000-\u0020\\]/.test(path) ||
      !Buffer.isBuffer(body) ||
      body.length > maxRequest ||
      ++calls > 100 ||
      pending >= 6
    )
      throw Error('Request outside the local API test limits.')
    const safe = {}
    for (const [key, value] of Object.entries(headers)) {
      if (
        ['accept', 'content-type', 'authorization'].includes(key.toLowerCase()) &&
        typeof value === 'string' &&
        value.length <= 4096 &&
        !/[\r\n]/.test(value)
      )
        safe[key.toLowerCase()] = value
    }
    pending++
    try {
      const out = await docker(
        [
          'exec',
          '--interactive',
          '--workdir=/tmp',
          name,
          '/usr/bin/timeout',
          '5s',
          '/usr/local/bin/node',
          '--input-type=commonjs',
          '-e',
          '(' + sendLocal.toString() + ')()',
        ],
        signal,
        JSON.stringify({ method, path, headers: safe, body: body.toString('base64') }),
      )
      const result = JSON.parse(out)
      if (
        !Number.isInteger(result?.status) ||
        result.status < 200 ||
        result.status > 599 ||
        typeof result.body !== 'string'
      )
        throw Error('Missing response.')
      const data = Buffer.from(result.body, 'base64')
      if (data.length > maxResponse) throw Error('API response too large.')
      // Never turn API data into executable HTML or a redirect in the browser.
      const contentType = /^application\/(?:[\w.-]+\+)?json\b/i.test(result.contentType)
        ? 'application/json'
        : 'text/plain'
      return { status: result.status, contentType, body: data }
    } finally {
      pending--
    }
  }
}

const commonFlags = [
  'run',
  '--detach',
  '--rm',
  '--pull=never',
  '--read-only',
  '--user=65534:65534',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--cpus=1',
  '--memory=768m',
  '--memory-swap=768m',
  '--pids-limit=128',
  '--ulimit=nofile=2048:2048',
  '--log-driver=none',
  '--tmpfs=/tmp:rw,nosuid,nodev,size=96m,mode=1777',
  '--env=HOME=/tmp',
  '--entrypoint=/usr/bin/timeout',
]

export async function startBackend({ root, signal, restoredDir, onProgress = () => {} }, adapters = {}) {
  const base = { id: 'live-backend', title: 'Backend startup and health', category: 'testing' }
  const skip = (summary) => ({ checks: [{ ...base, status: 'skip', summary }] })
  const source = await realpath(root)
  const server = await detect(source, signal)
  if (!server) return { checks: [] }
  if (!server.name)
    return skip(
      'We found a Node.js server package but no supported JavaScript entry file. Servers that need a build step require a prepared environment.',
    )
  if (process.env.AUTOTEST_RUNNER !== 'docker')
    return skip(
      'The Node.js backend' +
        (server.mongo ? ' and its MongoDB database' : '') +
        ' require the isolated Docker runner. Server-dependent features remain unverified.',
    )
  if (!server.lock)
    return skip(
      'The backend needs a package-lock.json file to restore dependencies without running installers.',
    )
  if (/[,"\n\r]/.test(source)) return skip('The project is stored in a path the Docker runner cannot mount.')
  const nodeImage = process.env.AUTOTEST_NODE_IMAGE || 'node:24-bookworm-slim'
  const mongoImage = process.env.AUTOTEST_MONGO_IMAGE || 'mongo:8.0'
  const images = server.mongo ? [nodeImage, mongoImage] : [nodeImage]
  for (const image of images) {
    if (!/^[\w][\w./:@-]*$/.test(image)) return skip('The local runner image name is invalid.')
    try {
      await docker(['image', 'inspect', '--format={{.Id}}', image], signal)
    } catch {
      signal?.throwIfAborted()
      return skip('Check Docker and the local ' + image + ' image. The backend environment was unavailable.')
    }
  }
  const name = 'autotest-api-' + randomUUID()
  const db = name + '-mongo'
  const launched = []
  const closing = new AbortController()
  const lifetime = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal
  let cleanup
  const close = () => {
    if (!cleanup) {
      closing.abort()
      signal?.removeEventListener('abort', close)
      cleanup = (async () => {
        for (const id of launched.reverse()) await docker(['rm', '--force', id]).catch(() => {})
      })()
    }
    return cleanup
  }
  let failure = 'The backend dependencies could not be restored from the package lock.'
  try {
    onProgress(0, 'Preparing the isolated API environment')
    const hydrate = adapters.hydrate || (await import('./deps.mjs')).hydrate
    if (!restoredDir || (await realpath(restoredDir)) !== server.dir)
      await hydrate({
        dir: server.dir,
        signal: lifetime,
        progress: (n, msg) => onProgress(Math.round(n * 0.65), msg),
      })
    lifetime.throwIfAborted()
    if (server.mongo) {
      failure = 'The disposable MongoDB environment could not start.'
      onProgress(68, 'Starting an empty temporary MongoDB database')
      launched.push(db)
      await docker(
        [
          ...commonFlags,
          '--name',
          db,
          '--network=none',
          '--tmpfs=/data/db:rw,nosuid,nodev,size=384m,mode=1777',
          '--tmpfs=/data/configdb:rw,nosuid,nodev,size=32m,mode=1777',
          mongoImage,
          '--signal=KILL',
          '240s',
          'mongod',
          '--bind_ip',
          '127.0.0.1',
          '--wiredTigerCacheSizeGB',
          '0.25',
          '--nounixsocket',
        ],
        lifetime,
      )
    }
    failure =
      'The isolated server did not start. It may need a build step, additional settings or a service unavailable offline.'
    onProgress(75, 'Starting the backend with disposable settings')
    launched.push(name)
    const url = 'mongodb://127.0.0.1:27017/autotest'
    const env = {
      NODE_ENV: 'test',
      PORT: '5000',
      HOST: '127.0.0.1',
      FRONTEND_URL: 'https://app.invalid',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      ENCRYPTION_KEY: randomBytes(16).toString('hex'),
      ENCRYPTION_IV: randomBytes(8).toString('hex'),
      ...(server.mongo ? { MONGODB_URI: url, MONGO_URI: url, MONGO_URL: url } : {}),
    }
    await docker(
      [
        ...commonFlags,
        '--name',
        name,
        server.mongo ? '--network=container:' + db : '--network=none',
        '--mount',
        'type=bind,src=' + source + ',dst=/project,readonly',
        '--workdir=/project/' + server.folder,
        ...Object.entries(env).map(([k, v]) => '--env=' + k + '=' + v),
        nodeImage,
        '--signal=KILL',
        '210s',
        '/usr/local/bin/node',
        './' + server.name,
      ],
      lifetime,
    )
    onProgress(85, 'Checking the isolated backend response')
    const request = requestChannel(name, lifetime)
    let response
    for (let i = 0; i < 12; i++) {
      try {
        response = await request({ path: '/api/health' })
        break
      } catch {
        lifetime.throwIfAborted()
        if (i >= 11 || (await docker(['inspect', '--format={{.State.Running}}', name], lifetime)) !== 'true')
          throw Error()
        await pause(350, undefined, { signal: lifetime })
      }
    }
    let endpoint = '/api/health'
    if ([404, 405].includes(response.status)) {
      endpoint = '/health'
      response = await request({ path: endpoint })
    }
    const { status } = response
    const ok = status >= 200 && status < 300
    const summary = ok
      ? 'The local server responded to ' +
        endpoint +
        ' with HTTP ' +
        status +
        '. This checks availability only.'
      : 'The server responded with HTTP ' +
        status +
        ' at ' +
        endpoint +
        '. A working health endpoint could not be confirmed.'
    const check = {
      ...base,
      summary,
      status: ok ? 'pass' : status >= 500 ? 'fail' : 'skip',
      evidence: [
        {
          file: path.posix.join(server.folder, server.name),
          detail:
            'GET ' +
            endpoint +
            ' returned HTTP ' +
            status +
            '. ' +
            (server.mongo
              ? 'The test environment used an empty disposable MongoDB instance.'
              : 'No external services were connected.'),
        },
      ],
    }
    if (status >= 500)
      check.fix = 'Check the server startup settings and required services, then repeat the health check.'
    lifetime.throwIfAborted()
    signal?.addEventListener('abort', close, { once: true })
    onProgress(100, 'Finished checking the backend')
    return { checks: [check], request, close }
  } catch {
    await close()
    signal?.throwIfAborted()
    return skip(failure)
  }
}
