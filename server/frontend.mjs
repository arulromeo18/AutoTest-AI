import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { parse, serialize } from 'parse5'
import { hydrate, pathParts, smallText, SetupError } from './deps.mjs'

export async function discover(root, signal) {
  const queue = [''],
    candidates = []
  let count = 0
  while (queue.length && count++ < 1200) {
    signal.throwIfAborted()
    const rel = queue.shift()
    const dir = path.resolve(root, rel)
    const entries = await readdir(dir, { withFileTypes: true })
    const files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name))
    if (files.has('index.html')) {
      let rank = rel ? 0 : 3
      if (files.has('package.json')) rank += 5
      if (/(^|\/)(client|frontend|web|app|ui)$/i.test(rel)) rank += 4
      if (/(^|\/)(docs|example|examples|test|tests|demo|fixtures|dist|build)(\/|$)/i.test(rel)) rank -= 8
      const candidate = { dir, rel, rank }
      if (rel && path.basename(dir) === 'public') {
        const parent = path.dirname(dir)
        if (await smallText(path.join(parent, 'package.json'))) {
          const sources = await readdir(path.join(parent, 'src'), { withFileTypes: true }).catch(() => [])
          const names = new Set(sources.filter((item) => item.isFile()).map((item) => item.name))
          const entry = ['index', 'main']
            .flatMap((name) => ['tsx', 'jsx', 'ts', 'js'].map((ext) => name + '.' + ext))
            .find((name) => names.has(name))
          if (entry) {
            candidate.templateEntry = 'src/' + entry
            candidate.rank += 6
          }
        }
      }
      candidates.push(candidate)
    }
    if (rel.split('/').length < 6)
      for (const e of entries) {
        if (
          !e.isDirectory() ||
          e.name.startsWith('.') ||
          /^(node_modules|vendor|coverage|venv|__pycache__)$/.test(e.name)
        )
          continue
        if (queue.length < 1200) queue.push(rel ? rel + '/' + e.name : e.name)
      }
  }
  return candidates.sort((a, b) => b.rank - a.rank || a.rel.length - b.rel.length)
}

// Only the trusted bundler runs here. Repository plugins and build scripts never run.
export function bundle(dir, entry, signal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./bundle-worker.mjs', import.meta.url), {
    workerData: { dir, entry },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 420 },
  })
  let timer, abort
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => reject(new SetupError('The frontend build took longer than 90 seconds.')), 90000)
    worker.once('message', (result) =>
      result.error ? reject(new SetupError(result.error)) : resolve(result),
    )
    worker.once('error', reject)
    worker.once('exit', () => reject(new SetupError('The frontend build exceeded its resource budget.')))
  }).finally(async () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    await worker.terminate()
  })
}
export async function prepareSite({ candidate, signal, progress }) {
  const { rel, templateEntry } = candidate
  let dir = candidate.dir
  let html = await smallText(path.join(dir, 'index.html'), 2 * 1024 ** 2)
  if (!html) throw new SetupError('The selected index.html is empty or exceeds 2 MiB.')
  // CRA places its HTML template under public and injects the entry at build time.
  // Build from source without loading react-scripts or the project's configuration.
  if (templateEntry) html = html.replaceAll('%PUBLIC_URL%', '')
  const doc = parse(html)
  const queue = [doc]
  let script, head, body
  for (const node of queue) {
    if (node.tagName === 'head') head = node
    if (node.tagName === 'body') body = node
    if (
      node.tagName === 'script' &&
      node.attrs.some((a) => a.name === 'type' && a.value === 'module') &&
      node.attrs.some((a) => a.name === 'src')
    )
      script ??= node
    for (const child of node.childNodes || []) queue.push(child)
  }
  if (!script && templateEntry && body) {
    dir = path.dirname(dir)
    script = {
      nodeName: 'script',
      tagName: 'script',
      namespaceURI: body.namespaceURI,
      parentNode: body,
      attrs: [
        { name: 'type', value: 'module' },
        { name: 'src', value: templateEntry },
      ],
      childNodes: [],
    }
    body.childNodes.push(script)
  }
  const src = script?.attrs.find((a) => a.name === 'src')
  const virtual = new Map()
  const base = { dir, rel, virtual, spa: false, html, packages: 0 }
  if (!src || /^(?:[a-z]+:|\/\/)/i.test(src.value)) return base
  const entry = src.value.replace(/^(\.\/|\/)/, '').split(/[?#]/)[0]
  if (!pathParts(entry) || !/\.[cm]?[jt]sx?$/.test(entry)) return base
  const manifest = await smallText(path.join(dir, 'package.json'))
  if (!manifest && !/\.[jt]sx$|\.ts$/.test(entry)) return base
  let pkg
  try {
    pkg = JSON.parse(manifest || '{}')
  } catch {
    throw new SetupError('The frontend package.json could not be read.')
  }
  if (
    Object.keys(pkg.dependencies || {}).length ||
    (await stat(path.join(dir, 'package-lock.json')).catch(() => false))
  ) {
    const data = await hydrate({ dir, signal, progress: (n, msg) => progress(n * 0.8, msg) })
    base.packages = data.packages
    base.restoredDir = dir
  }
  progress(82, 'Bundling the frontend without running installation scripts')
  const built = await bundle(dir, entry, signal)
  src.value = '/__autotest__/main.js'
  script.attrs = script.attrs.filter((a) => a.name !== 'integrity')
  virtual.set(src.value, built.js)
  if (built.css) {
    virtual.set('/__autotest__/main.css', built.css)
    head.childNodes.push({
      nodeName: 'link',
      tagName: 'link',
      namespaceURI: head.namespaceURI,
      parentNode: head,
      attrs: [
        { name: 'href', value: '/__autotest__/main.css' },
        { name: 'rel', value: 'stylesheet' },
      ],
      childNodes: [],
    })
  }
  return { ...base, html: serialize(doc), spa: true, styleNote: built.styleNote }
}
