import { parentPort, workerData } from 'node:worker_threads'
import { join, posix } from 'node:path'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { inspectPython, inspectScript } from './analysis-code.mjs'
import { inspectHTML } from './analysis-markup.mjs'
import { collectChecks } from './analysis-checks.mjs'
import { pageReport } from './analysis-pages.mjs'

const { root } = workerData
const MiB = 1024 ** 2
const languages = {
  js: 'JavaScript',
  cjs: 'JavaScript',
  mjs: 'JavaScript',
  jsx: 'JavaScript',
  ts: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  tsx: 'TypeScript',
  py: 'Python',
  pyw: 'Python',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  go: 'Go',
  rs: 'Rust',
  rb: 'Ruby',
  java: 'Java',
  php: 'PHP',
  cpp: 'C++',
  c: 'C',
  cs: 'C#',
  kt: 'Kotlin',
  swift: 'Swift',
  sql: 'SQL',
  dart: 'Dart',
  sh: 'Shell',
}
const supported = new Set(['JavaScript', 'TypeScript', 'Python', 'HTML'])
const generated =
  /(^|\/)(node_modules|vendor|dist|build|coverage|\.git|\.next|\.venv|venv|__pycache__|\.cache|out|target)\/|\.min\.(js|css)$|\.d\.[cm]?ts$/i
const knownFrameworks = new Map(
  Object.entries({
    react: 'React',
    'react-router': 'React Router',
    'react-router-dom': 'React Router',
    next: 'Next.js',
    vue: 'Vue',
    nuxt: 'Nuxt',
    svelte: 'Svelte',
    astro: 'Astro',
    '@angular/core': 'Angular',
    express: 'Express',
    fastify: 'Fastify',
    '@nestjs/core': 'NestJS',
    hono: 'Hono',
    koa: 'Koa',
    django: 'Django',
    flask: 'Flask',
    fastapi: 'FastAPI',
    starlette: 'Starlette',
    streamlit: 'Streamlit',
    pytest: 'pytest',
    jest: 'Jest',
    vitest: 'Vitest',
    '@playwright/test': 'Playwright',
    cypress: 'Cypress',
    vite: 'Vite',
    tailwindcss: 'Tailwind CSS',
  }),
)
const frameworks = new Set()
function detect(name) {
  const framework = knownFrameworks.get(name.toLowerCase())
  if (framework) frameworks.add(framework)
}

const metrics = {
  files: 0,
  sourceFiles: 0,
  scannedFiles: 0,
  lines: 0,
  testFiles: 0,
  omittedFiles: 0,
  generatedFiles: 0,
  scannedBytes: 0,
  unsupportedFiles: 0,
}
const progress = (percent, message) => parentPort.postMessage({ percent, message })
const langSizes = new Map(),
  paths = new Set(),
  candidates = [],
  tests = []
const { record, finish } = collectChecks()
const skipped = []
const routes = new Set(),
  reviewedPages = [],
  nextRoots = new Set()

function inventory() {
  const pending = ['']
  while (pending.length) {
    const folder = pending.pop()
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const file = folder ? folder + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        pending.push(file)
        continue
      }
      if (!entry.isFile()) continue
      paths.add(file)
      metrics.files++
      if (generated.test(file)) {
        metrics.generatedFiles++
        continue
      }
      const extension = posix.extname(file).slice(1).toLowerCase()
      const language = Object.hasOwn(languages, extension) && languages[extension]
      const manifest = /^(package\.json|requirements(?:[-.]\w+)?\.txt|pyproject\.toml)$/i.test(entry.name)
      const image = /^(png|jpeg|jpg|webp|avif|gif|svg)$/.test(extension)
      if (!language && !manifest && !image) continue
      const bytes = statSync(join(root, file)).size
      if (image) {
        record(
          'image-size',
          bytes > MiB && { file, detail: 'This image is ' + (bytes / MiB).toFixed(2) + ' MiB.' },
        )
        continue
      }
      if (language) {
        langSizes.set(language, (langSizes.get(language) || 0) + bytes)
        if (!supported.has(language)) {
          metrics.unsupportedFiles++
          continue
        }
      }
      const isTest =
        language !== 'HTML' &&
        !manifest &&
        /(^|\/)(__tests__|tests?)\/|(^|\/)test_|[._-](test|spec|cy)\.\w+$|(^|\/)test\.\w+$/i.test(file)
      if (isTest) {
        metrics.testFiles++
        if (tests.length < 5) tests.push({ file, detail: 'Likely test file based on its name or folder.' })
      }
      const priority = manifest ? 0 : /^(index|main|app|server)\./i.test(entry.name) ? 1 : isTest ? 2 : 3
      candidates.push({ file, isTest, bytes, language, priority })
    }
  }
  metrics.sourceFiles = candidates.length
  candidates.sort(
    (a, b) => a.priority - b.priority || a.file.length - b.file.length || a.file.localeCompare(b.file),
  )
}

function inspectManifest(file, source) {
  if (posix.basename(file).toLowerCase() === 'package.json') {
    let pkg
    try {
      pkg = JSON.parse(source)
    } catch {}
    const invalid = !pkg || typeof pkg !== 'object' || Array.isArray(pkg)
    record('package-json', invalid && { file, detail: 'Expected a JSON object in package.json.' })
    if (invalid) return
    for (const list of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
      if (list && typeof list === 'object') {
        Object.keys(list).forEach(detect)
        if (Object.hasOwn(list, 'next')) nextRoots.add(posix.dirname(file))
      }
    }
  } else {
    for (const line of source.split('\n')) {
      for (const match of line
        .split('#', 1)[0]
        .matchAll(/(?:^|["'])\s*(django|flask|fastapi|starlette|streamlit|pytest)\b/gi))
        detect(match[1])
    }
  }
}

function review(entry) {
  const { file, language, bytes, isTest } = entry
  const omit = (detail) => {
    metrics.omittedFiles++
    if (skipped.length < 6) skipped.push({ file, detail })
  }
  if (bytes > 512 * 1024) return omit('File is larger than 512 KiB.')
  if (metrics.scannedBytes + bytes > 32 * MiB || metrics.scannedFiles >= 4000)
    return omit('Source review budget reached.')
  const source = readFileSync(join(root, file), 'utf8').replace(/^\uFEFF/, '')
  if (source.includes('\0')) return omit('Binary data or unsupported text encoding.')
  const ctx = { file, paths, isTest, record, detect, routes }
  try {
    if (!language) inspectManifest(file, source)
    else if (language === 'HTML') inspectHTML(ctx, source, inspectScript)
    else if (language === 'Python') inspectPython(ctx, source)
    else inspectScript(ctx, source)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return omit('File is too deeply nested for the parser.')
  }
  if (language && !isTest) {
    const pattern =
      language === 'HTML'
        ? /<!--\s*(?:TODO|FIXME)\b/i
        : language === 'Python'
          ? /^[ \t]*#[ \t]*(?:TODO|FIXME)\b/i
          : /^[ \t]*(?:\/\/|\/\*+|\*)[ \t]*(?:TODO|FIXME)\b/i
    const marker = source.split('\n').findIndex((line) => pattern.test(line))
    record(
      'unfinished',
      marker >= 0 && { file, line: marker + 1, detail: 'Reminder to complete or fix this code.' },
    )
  }
  metrics.scannedFiles++
  if (!isTest && language) reviewedPages.push(file)
  metrics.scannedBytes += bytes
  metrics.lines += (source.match(/\n/g)?.length || 0) + (source && !source.endsWith('\n') ? 1 : 0)
}

function projectType() {
  const web =
    ['HTML', 'Vue', 'Svelte', 'Astro'].some((name) => langSizes.has(name)) ||
    ['React', 'React Router', 'Next.js', 'Vue', 'Nuxt', 'Angular', 'Svelte', 'Astro'].some((name) =>
      frameworks.has(name),
    )
  const api = ['Express', 'Fastify', 'NestJS', 'Koa', 'Hono', 'Flask', 'Django', 'FastAPI', 'Starlette'].some(
    (name) => frameworks.has(name),
  )
  if (web && api) return 'Full-stack web project'
  if (web) return 'Web project'
  if (api) return 'Web service'
  return ranking.length ? ranking[0].name + ' project' : 'Repository'
}

progress(0, 'Identifying source files and project languages')
inventory()
progress(10, 'Reviewing source code and page structure')
let last = 10
for (const [index, entry] of candidates.entries()) {
  review(entry)
  const percent = 10 + Math.floor((85 * (index + 1)) / candidates.length)
  if (percent - last >= 10) {
    progress(
      percent,
      'Reviewed ' + (index + 1) + ' of ' + candidates.length + ' source and configuration files',
    )
    last = percent
  }
}
const checks = finish()
if (['Python', 'TypeScript', 'JavaScript'].some((lang) => langSizes.has(lang))) {
  const count = metrics.testFiles
  checks.push({
    id: 'test-files',
    category: 'testing',
    title: 'Automated test files',
    status: count ? 'pass' : 'warn',
    summary: count
      ? 'Found ' +
        count +
        ' likely test ' +
        (count === 1 ? 'file' : 'files') +
        ' by name or folder. This does not show whether the tests pass.'
      : 'We found no JavaScript, TypeScript or Python files with common test names or locations.',
    ...(count
      ? { evidence: tests }
      : {
          impact:
            'Changes may break behavior without anyone noticing. Tests with custom names may still exist.',
          fix: 'Check for an existing test command. If tests are missing, add one for a main workflow and one for an error case.',
        }),
  })
}
if (metrics.omittedFiles || metrics.unsupportedFiles || !metrics.scannedFiles) {
  const limits = []
  if (!metrics.scannedFiles) limits.push('No supported source or configuration files could be reviewed.')
  if (metrics.unsupportedFiles)
    limits.push(
      'We counted ' +
        metrics.unsupportedFiles +
        (metrics.unsupportedFiles === 1 ? ' file' : ' files') +
        ' by language only. Code checks support JavaScript, TypeScript, Python and HTML.',
    )
  if (metrics.omittedFiles)
    limits.push(
      'We skipped ' +
        metrics.omittedFiles +
        (metrics.omittedFiles === 1 ? ' file' : ' files') +
        ' due to size, complexity or encoding limits.',
    )
  checks.push({
    id: 'source-scope',
    category: 'quality',
    title: 'Source review limits',
    status: 'skip',
    summary: limits.join(' '),
    evidence: skipped,
  })
}
const ranking = [...langSizes].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes)
progress(100, 'Source review complete')
parentPort.postMessage({
  result: {
    projectType: projectType(),
    languages: ranking,
    frameworks: [...frameworks],
    metrics,
    checks,
    ...pageReport(routes, reviewedPages, nextRoots, paths),
  },
})
