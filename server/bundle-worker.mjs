import { parentPort, workerData } from 'node:worker_threads'
import { join, resolve, relative, isAbsolute, sep, extname } from 'node:path'
import { stat, readFile } from 'node:fs/promises'
import { build, stop } from 'esbuild'
import { smallText } from './deps.mjs'
import JSON5 from 'json5'
import postcss from 'postcss'
import tailwind from 'tailwindcss'

const { dir, entry } = workerData
const inside = (p) => {
  const rel = relative(dir, p)
  return !isAbsolute(rel) && !rel.startsWith('..') && !rel.includes(':')
}
const quota = 1024 ** 2
const alias = {}
const content = []
let totalBytes = 0,
  styleNote = ''
async function compile() {
  const src = join(dir, 'src')
  if ((await stat(src).catch(() => null))?.isDirectory()) alias['@'] = src
  for (const filename of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
    const config = await smallText(join(dir, filename), 180000)
    for (const match of config.matchAll(
      /['"](@[a-z0-9_-]*)['"]\s*:\s*path\.resolve\(\s*__dirname\s*,\s*['"](\.\/)?(src(?:\/[\w-]+)*)['"]\s*\)/gi,
    )) {
      alias[match[1]] = join(dir, match[3])
    }
  }
  const plugin = {
    name: 'snapshot-only',
    setup(api) {
      api.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return
        if (/^(?:data:|https?:|\/\/)/.test(args.path)) return { path: args.path, external: true }
        if (args.path.startsWith('/')) {
          const p = resolve(dir, '.' + args.path)
          if (inside(p)) return { path: p }
        }
        if (
          args.path.includes('\\') ||
          args.path.includes(':') ||
          args.path.startsWith('/') ||
          (args.path.startsWith('.') && !inside(resolve(args.resolveDir, args.path)))
        )
          throw Error('Import leaves the application folder')
      })
      api.onLoad({ filter: /.*/, namespace: 'file' }, async (args) => {
        if (!inside(args.path)) {
          if (process.env.AUTOTEST_DEBUG) console.error('Blocked out-of-root file', args.path)
          throw Error('Import outside this snapshot')
        }
        const size = (await stat(args.path)).size
        totalBytes += size
        if (size > 24 * quota || totalBytes > 150 * quota) throw Error('Frontend bundle is too large')
        if (!args.path.includes(sep + 'node_modules' + sep) && /\.[cm]?[jt]sx?$/i.test(args.path)) {
          const contents = await readFile(args.path, 'utf8')
          if (totalBytes <= 24 * quota && size < quota) content.push(contents)
          return {
            contents,
            loader: /\.[cm]?js$/i.test(args.path)
              ? 'jsx'
              : extname(args.path)
                  .slice(1)
                  .replace(/^([cm])ts$/, 'ts'),
          }
        }
      })
    },
  }
  const result = await build({
    absWorkingDir: dir,
    entryPoints: [join(dir, entry)],
    bundle: true,
    write: false,
    outfile: '__autotest__/main.js',
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    alias,
    jsx: 'automatic',
    logLevel: 'silent',
    tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
    plugins: [plugin],
    legalComments: 'none',
    define: {
      'import.meta.env': JSON.stringify({
        MODE: 'production',
        PROD: true,
        DEV: false,
        BASE_URL: '/',
        SSR: false,
      }),
      'process.env.NODE_ENV': '"production"',
      'process.env': JSON.stringify({ NODE_ENV: 'production', PUBLIC_URL: '' }),
    },
    loader: Object.fromEntries(
      ['png', 'webp', 'gif', 'ico', 'jpg', 'jpeg', 'woff', 'woff2', 'ttf', 'svg', 'avif'].map((ext) => [
        '.' + ext,
        'dataurl',
      ]),
    ),
  })
  if (result.outputFiles.some((file) => file.contents.length > 36 * quota))
    throw Error('Build output is too large')
  const js = result.outputFiles.find((f) => f.path.endsWith('.js')).contents
  let css = result.outputFiles.find((f) => f.path.endsWith('.css'))?.text
  if (css?.includes('@tailwind')) {
    try {
      // Pass only literal theme data and raw source strings. Never allow CSS to load a config module.
      const root = postcss.parse(css, { from: undefined, map: false })
      root.walkAtRules((rule) => {
        if (rule.name.toLowerCase() === 'config') throw Error('Dynamic config')
      })
      const raw = await smallText(join(dir, 'tailwind.config.js'), 64000)
      let theme = {}
      try {
        const literal = raw
          .replace(/^[\s\S]*?(?:export\s+default|module\.exports\s*=)/, '')
          .trim()
          .replace(/;$/, '')
          .replace(/([{,]\s*)(\d+)\s*:/g, '$1"$2":')
        const parsed = JSON5.parse(literal, (key, v) =>
          ['constructor', 'prototype', '__proto__'].includes(key) ? undefined : v,
        )
        if (parsed?.theme?.extend) theme = { extend: parsed.theme.extend }
      } catch {}
      const tw = tailwind({
        content: [{ raw: content.join('\n').slice(0, 6 * quota), extension: 'tsx' }],
        theme,
        plugins: [],
      })
      css = (await postcss([tw]).process(root, { from: undefined, map: false })).css
    } catch (err) {
      if (process.env.AUTOTEST_DEBUG) console.error('CSS', err.message.slice(0, 400))
      styleNote = 'Some Tailwind styles could not be compiled. Confirm the layout with the original build.'
    }
  }
  return { js, css, styleNote }
}
try {
  parentPort.postMessage(await compile())
} catch (e) {
  const diagnostic = e.errors?.[0]
  const reason = diagnostic
    ? [(diagnostic.location?.file || '').slice(0, 100), diagnostic.text].join(' ')
    : e.message
  parentPort.postMessage({
    error: 'The isolated web build could not finish. ' + reason.replaceAll(dir, '').slice(0, 260),
  })
} finally {
  stop()
}
