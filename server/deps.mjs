// Only registry tarballs pinned by a v2/v3 lockfile. Do not invoke npm, package
// scripts, git, local dependencies, .npmrc or any executable from a dependency.
import { createHash } from 'node:crypto'
import { stat, readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tar from 'tar-stream'
const MiB = 1024 * 1024
export class SetupError extends Error {}
const fail = (reason) => {
  throw new SetupError(reason)
}
export function pathParts(name) {
  if (typeof name !== 'string' || name.length > 520) return
  const parts = name.split('/')
  if (
    parts.length > 45 ||
    parts.some(
      (p) =>
        !p ||
        p === '.' ||
        p === '..' ||
        /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(p) ||
        /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(p),
    )
  )
    return
  return parts
}

export async function smallText(file, max = MiB) {
  const st = await stat(file).catch(() => null)
  return st?.isFile() && st.size <= max ? await readFile(file, 'utf8') : ''
}

async function unpack(data, folder, signal, budget) {
  const pack = tar.extract()
  const stream = pipeline(
    Readable.from([data]),
    createGunzip(),
    async function* (chunks) {
      for await (const chunk of chunks) {
        budget.expanded += chunk.length
        if (budget.expanded > 640 * MiB) fail('Dependency files exceed the extraction limit.')
        yield chunk
      }
    },
    pack,
    { signal },
  )
  stream.catch(() => {})
  const created = new Set()
  try {
    for await (const file of pack) {
      const { name, type, size } = file.header
      if (++budget.entries > 85000) fail('There are too many files in the dependencies.')
      if (type !== 'file' || /(\.map|\.d\.[cm]?ts|\.md)$/i.test(name)) {
        file.resume()
        continue
      }
      const parts = pathParts(name)
      if (!parts || parts.length < 2 || parts.some((p) => p.toLowerCase() === 'node_modules'))
        fail('An unsupported dependency path was blocked.')
      if (size > 40 * MiB) fail('A dependency file is too large for this runner.')
      const path = join(folder, ...parts.slice(1)),
        parent = dirname(path)
      if (!created.has(parent)) {
        await mkdir(parent, { recursive: true, mode: 0o755 })
        created.add(parent)
      }
      const chunks = []
      for await (const chunk of file) chunks.push(chunk)
      await writeFile(path, Buffer.concat(chunks), { flag: 'wx', mode: 0o644, signal })
    }
    await stream
  } finally {
    pack.destroy()
    await stream.catch(() => {})
  }
}

async function fetchPinned(pkg, signal, budget) {
  const { resolved, integrity } = pkg
  if (
    typeof resolved !== 'string' ||
    !/^https:\/\/registry\.npmjs\.org\/(?:@[\w.-]+\/)?[\w.-]+\/-\/[\w.+-]+\.tgz$/.test(resolved) ||
    resolved.includes('/../') ||
    typeof integrity !== 'string' ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)
  )
    fail('This project requires packages without a supported npm registry URL and SHA-512 lock.')
  const res = await fetch(resolved, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    redirect: 'error',
  })
  if (!res.ok) {
    await res.body?.cancel()
    fail(
      'The npm registry returned HTTP ' + res.status + ' while preparing ' + resolved.split('/').pop() + '.',
    )
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of res.body) {
    bytes += chunk.length
    budget.bytes += chunk.length
    if (bytes > 48 * MiB || budget.bytes > 192 * MiB) fail('The dependency download limit was reached.')
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  if ('sha512-' + createHash('sha512').update(data).digest('base64') !== integrity)
    fail('A package did not match the saved integrity hash.')
  return data
}
export async function hydrate({ dir, signal = AbortSignal.timeout(240000), progress = () => {} }) {
  signal.throwIfAborted()
  const text = await smallText(join(dir, 'package-lock.json'), 12 * MiB)
  if (!text) fail('The app needs a package-lock.json file to build its dependencies.')
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    fail('The package lock is not valid JSON.')
  }
  if (!lock?.packages || ![2, 3].includes(lock.lockfileVersion))
    fail('Only npm lockfiles v2 and v3 are supported.')
  const packages = Object.entries(lock.packages).filter(([key, p]) => key && p && !p.dev)
  if (packages.length > 900) fail('The app exceeds the 900-package dependency budget.')
  for (const [key] of packages)
    if (
      !pathParts(key) ||
      !/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(key)
    )
      fail('Linked workspaces or unsupported package paths require a dedicated runner.')
  if (await stat(join(dir, 'node_modules')).catch(() => null))
    fail('This snapshot already contains a dependency folder. Use a clean repository.')
  const budget = { bytes: 0, expanded: 0, entries: 0 }
  const controller = new AbortController()
  const limit = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(240000)])
  let index = 0,
    done = 0,
    last = 0
  async function worker() {
    while (index < packages.length) {
      limit.throwIfAborted()
      const [key, pkg] = packages[index++]
      const data = await fetchPinned(pkg, limit, budget)
      await unpack(data, join(dir, key), limit, budget)
      done++
      if (Date.now() - last > 650 || done === packages.length) {
        progress(
          Math.floor((100 * done) / packages.length),
          `Prepared ${done} of ${packages.length} locked packages`,
        )
        last = Date.now()
      }
    }
  }
  const workers = Array.from({ length: 6 }, worker)
  try {
    await Promise.all(workers)
  } catch (e) {
    controller.abort()
    await Promise.allSettled(workers)
    signal.throwIfAborted()
    if (e instanceof SetupError) throw e
    if (process.env.AUTOTEST_DEBUG) console.error('Package preparation', e)
    fail(
      'Could not prepare locked npm packages. Check registry access, package files and available disk space.',
    )
  }
  return { packages: done, bytes: budget.bytes }
}
